import type { RegisteredDocument, RegistrationBatch } from '../domain/document';
import { ReaderFailure } from '../domain/errors';
import { nativeFailure } from '../native/client';
import type { DesktopClient, OpenEventEnvelope } from '../native/desktop-client';
import type { BulkProgress } from '../contracts/v03-bulk';

export type OpenDisposition =
  | { readonly status: 'accepted'; readonly ownership: 'caller' }
  | { readonly status: 'discarded'; readonly ownership: 'queue'; readonly registrySafe: true };
export interface OpenAcceptance<Navigation> {
  readonly eventId: string; readonly sequence: number; readonly origin: 'system' | 'drop';
  readonly navigation: Navigation;
  readonly latestRegistrations: readonly RegisteredDocument[];
  canActivate(): boolean;
}
interface Options<Navigation> {
  client: Pick<DesktopClient, 'onOpenAvailable' | 'listPendingOpenEvents' | 'ackOpenEvent'>;
  restored: Promise<void>;
  captureNavigationIntent(): Navigation;
  isNavigationCurrent(navigation: Navigation): boolean;
  acceptBatch(batch: RegistrationBatch, options: OpenAcceptance<Navigation>): Promise<OpenDisposition>;
  acceptBulk?(batch:BulkProgress,navigation:Navigation):Promise<void>;
  onBulkSnapshot?(batches:readonly BulkProgress[]):void;
  onFailures?(codes: readonly string[]): void;
  onError?(failure: ReaderFailure): void;
  listTimeoutMs?: number;
  ackTimeoutMs?: number;
}
interface JournalEntry {
  sequence: number; accepted: boolean; acked: boolean; ackAttempted: boolean;
  confirmation: Promise<void>; confirm(): void;
}
const WAIT_CANCELLED = Symbol('system-open-native-wait-cancelled');

/** One consumer per native queue. This module never reads a file or mutates a buffer/store. */
export class SystemOpenCoordinator<Navigation> {
  private started?: Promise<void>;
  private running?: Promise<void>;
  private unlisten?: () => void;
  private ready = false;
  private paused = false;
  private disposed = false;
  private wakeVersion = 0;
  private handledWake = 0;
  private lastAckSequence = -1;
  private pendingNavigation?: { value: Navigation };
  private eventNavigation = new Map<string, Navigation>();
  private journal = new Map<string, JournalEntry>();
  private failureSummary = '';
  private nativeWait?: AbortController;
  constructor(private readonly options: Options<Navigation>) {
    // A gate may reject before listener setup completes; retain its rejection for start().
    void options.restored.catch(() => {});
  }
  start(): Promise<void> {
    return this.started ??= this.initialize();
  }
  pause(): void { this.paused = true; this.nativeWait?.abort(); }
  async resume(): Promise<void> { this.paused = false; await this.start(); await this.drain(); }
  drain(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.pendingNavigation ??= { value: this.options.captureNavigationIntent() };
    this.wakeVersion++;
    if (!this.canRun()) return Promise.resolve();
    if (this.running) return this.running;
    return this.beginDrain();
  }
  dispose(): void { this.disposed = true; this.nativeWait?.abort(); this.unlisten?.(); this.unlisten = undefined; }
  private canRun(): boolean { return this.ready && !this.paused && !this.disposed; }
  private beginDrain(): Promise<void> {
    const task: Promise<void> = this.consume().catch(cause => {
      if (cause !== WAIT_CANCELLED) this.report(cause, 'system-open');
    }).finally(() => {
      if (this.running === task) this.running = undefined;
      // Include wakes arriving after the last empty-list check or during an unsuccessful attempt.
      if (this.canRun() && this.handledWake !== this.wakeVersion) return this.beginDrain();
    });
    this.running = task;
    return task;
  }
  private async initialize(): Promise<void> {
    try {
      this.pendingNavigation ??= { value: this.options.captureNavigationIntent() };
      const unlisten = await this.options.client.onOpenAvailable(() => { void this.drain(); }, failure => this.report(failure, 'open-event'));
      if (this.disposed) { unlisten(); return; }
      this.unlisten = unlisten;
      await this.options.restored;
      if (this.disposed) return;
      this.ready = true;
      await this.drain();
    } catch (cause) { this.report(cause, 'system-open-start'); throw nativeFailure(cause, 'system-open-start'); }
  }
  private async consume(): Promise<void> {
    const timeoutAttempts = new Map<string, number>();
    consuming: while (this.canRun()) {
      const version = this.wakeVersion;
      this.handledWake = version;
      const navigation = this.pendingNavigation ? this.pendingNavigation.value : this.options.captureNavigationIntent();
      this.pendingNavigation = undefined;
      let pending;
      try {
        pending = await this.request('list_pending_open_events', () => this.options.client.listPendingOpenEvents(),
          this.options.listTimeoutMs ?? 3_000, 'OPEN_LIST_TIMEOUT');
      } catch (cause) {
        // A retry of an unobserved old list must not gain priority over a subsequent arrow.
        this.pendingNavigation = { value: navigation };
        throw cause;
      }
      const listed = new Set(pending.events.map(event => event.eventId));
      // Native list is the complete ready prefix. A previously adopted head that disappeared
      // was ACKed even if its reply was lost; retire its receipt instead of retaining it forever.
      for (const [id, receipt] of this.journal) {
        if (!receipt.acked && receipt.ackAttempted && !listed.has(id)) this.confirmAck(id, receipt);
      }
      this.pruneJournal();
      const latest = new Map<string, RegisteredDocument>();
      for (const event of pending.events) {
        if (!this.eventNavigation.has(event.eventId)) this.eventNavigation.set(event.eventId, navigation);
        for (const success of event.batch.successes) latest.set(success.document.id, success.document);
      }
      const latestRegistrations = Object.freeze([...latest.values()]);
      if (!this.canRun()) return;
      const summary = JSON.stringify(pending.failures);
      if (summary !== this.failureSummary) {
        this.failureSummary = summary;
        if (pending.failures.length) this.observe(() => this.options.onFailures?.(pending.failures));
      }
      if(pending.bulkBatches)this.options.onBulkSnapshot?.(pending.bulkBatches);
      for(const batch of pending.bulkBatches??[]){
        if(!this.canRun())return;
        await this.options.acceptBulk?.(batch,navigation);
      }
      if (!pending.events.length) {
        // Completing these native batches can free queued path budgets. Query
        // again instead of depending on a second OS wake that may be coalesced.
        if(this.options.acceptBulk&&pending.bulkBatches?.some(batch=>batch.status==='active'))continue;
        if (version !== this.wakeVersion) continue;
        return;
      }
      for (const event of pending.events) {
        if (!this.canRun()) return;
        let record = this.journal.get(event.eventId);
        if (record && record.sequence !== event.sequence) throw 'OPEN_EVENT_ID_REUSED';
        if (!record) {
          if (event.sequence <= this.lastAckSequence) throw 'OPEN_SEQUENCE_REGRESSED';
          const disposition = await this.options.acceptBatch(event.batch,
            this.acceptance(event, this.eventNavigation.get(event.eventId)!, latestRegistrations));
          const accepted = disposition?.status === 'accepted' && disposition.ownership === 'caller';
          if (!accepted && !(disposition?.status === 'discarded' && disposition.ownership === 'queue' && disposition.registrySafe === true)) {
            throw 'OPEN_OWNERSHIP_UNCONFIRMED';
          }
          let confirm!: () => void;
          const confirmation = new Promise<void>(resolve => { confirm = resolve; });
          record = { sequence: event.sequence, accepted, acked: false, ackAttempted: false, confirmation, confirm };
          this.journal.set(event.eventId, record);
        }
        // A close can begin while acceptBatch is transferring ownership. Keep its receipt for resume.
        if (!this.canRun()) return;
        // After two uncertain attempts, this final fresh list still shows the same head.
        // Keep the receipt and return control; a new drain/resume/wake can retry it.
        if ((timeoutAttempts.get(event.eventId) ?? 0) >= 2 && !record.acked) return;
        let waiting = true;
        const receipt = record;
        try {
          await this.request('ack_open_event', () => {
            receipt.ackAttempted = true;
            const reply = this.options.client.ackOpenEvent(event.eventId, receipt.accepted).then(() => {
              const changed = this.confirmAck(event.eventId, receipt);
              // A late real ACK can finish an in-flight retry, or wake an actor that stopped.
              if (!waiting && changed && this.canRun()) void this.drain();
            });
            return Promise.race([reply, receipt.confirmation]);
          }, this.options.ackTimeoutMs ?? 3_000, 'OPEN_ACK_TIMEOUT');
          this.confirmAck(event.eventId, receipt);
        } catch (cause) {
          if (cause instanceof ReaderFailure && cause.error.code === 'OPEN_ACK_TIMEOUT') {
            timeoutAttempts.set(event.eventId, (timeoutAttempts.get(event.eventId) ?? 0) + 1);
            this.report(cause, 'ack_open_event');
            // Verify the complete native prefix even with no new wake and after the last retry.
            continue consuming;
          }
          throw cause;
        } finally { waiting = false; }
      }
      // Always list again: wakes can coalesce while a batch/ACK is awaiting completion.
    }
  }
  private confirmAck(eventId: string, receipt: JournalEntry): boolean {
    if (this.disposed || receipt.acked || this.journal.get(eventId) !== receipt) return false;
    receipt.acked = true; receipt.confirm();
    this.eventNavigation.delete(eventId);
    this.lastAckSequence = Math.max(this.lastAckSequence, receipt.sequence);
    this.pruneJournal();
    return true;
  }
  private request<T>(operation: string, invoke: () => Promise<T>, milliseconds: number, timeoutCode: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const controller = new AbortController(); this.nativeWait = controller;
      let done = false;
      const finish = (complete: () => void) => {
        if (done) return;
        done = true; clearTimeout(timer); controller.signal.removeEventListener('abort', cancel);
        if (this.nativeWait === controller) this.nativeWait = undefined;
        complete();
      };
      const cancel = () => finish(() => reject(WAIT_CANCELLED));
      const timer = setTimeout(() => finish(() => reject(nativeFailure(timeoutCode, operation))), milliseconds);
      controller.signal.addEventListener('abort', cancel, { once: true });
      if (!this.canRun()) { cancel(); return; }
      try {
        // Both branches stay attached after timeout/cancellation; late rejection is observed.
        invoke().then(value => finish(() => resolve(value)), cause => finish(() => reject(nativeFailure(cause, operation))));
      } catch (cause) { finish(() => reject(nativeFailure(cause, operation))); }
    });
  }
  private acceptance(event: OpenEventEnvelope, navigation: Navigation, latestRegistrations: readonly RegisteredDocument[]): OpenAcceptance<Navigation> {
    return Object.freeze({ eventId: event.eventId, sequence: event.sequence, origin: event.origin, navigation, latestRegistrations,
      canActivate: () => this.canRun() && this.options.isNavigationCurrent(navigation) });
  }
  private pruneJournal(): void {
    for (const [id, entry] of this.journal) {
      if (this.journal.size <= 256) break;
      if (entry.acked) this.journal.delete(id);
    }
  }
  private report(cause: unknown, operation: string): void { this.observe(() => this.options.onError?.(nativeFailure(cause, operation))); }
  private observe(callback: () => void): void { try { callback(); } catch { /* Observers cannot change queue ownership. */ } }
}
