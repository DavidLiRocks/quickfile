import { documentEntry, type DocumentStore } from './document-store';
import type { SessionCoordinator } from '../session/coordinator';
import { sessionContent } from '../session/snapshot';
import type { PreviewHistoryClient } from '../native/preview-history-client';

/** One passive consumer; the extension never writes the main session. Receipt
 * and membership share the normal session CAS commit. Deletion follows flush;
 * a durable receipt makes crash/replay safe even after a later user close. */
export class PreviewHistoryCoordinator {
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private running: Promise<void> | null = null;
  constructor(private readonly options: {
    native: PreviewHistoryClient;
    store: Pick<DocumentStore, 'getSnapshot' | 'dispatch'>;
    session: Pick<SessionCoordinator, 'updateLazy' | 'flush'>;
    enqueue(operation: () => Promise<void>): Promise<void>;
    canRun(): boolean;
    canPoll?(): boolean;
    releaseUnadopted?(document: import('../domain/document').RegisteredDocument): Promise<void>;
    onError(cause: unknown): void;
  }) {}
  start(): void { void this.drain(); }
  drain(): Promise<void> {
    if (this.running) return this.running;
    clearTimeout(this.timer); this.timer = undefined;
    this.running = this.options.enqueue(async () => {
      const { native, store, session } = this.options;
      // Recover receipts first, including records deleted before a previous crash.
      for (const id of [...(store.getSnapshot().previewReceipts ?? [])]) {
        if (!this.active()) return;
        session.updateLazy(() => sessionContent(store.getSnapshot())); await session.flush();
        if (!this.active()) return;
        await native.ack(id); if (!this.active()) return; store.dispatch({ type: 'PREVIEW_ACKED', eventId: id });
      }
      // Yield after a bounded prefix so manual navigation/close can run.
      for (let i = 0; i < 16 && this.active() && (this.options.canPoll?.() ?? true); i++) {
        const event = await native.next();
        if (!event || !this.active()) return;
        const state = store.getSnapshot();
        const document = event.documentId && !documentEntry(state, event.documentId) ? await native.claim(event.eventId) : undefined;
        // This operation owns the Controller queue: if close began while native
        // registration was awaited, leave the record for next startup. The next
        // claim preserves the same native owner rather than replacing it.
        if (!this.active()) {
          if (document && !documentEntry(store.getSnapshot(), document.id)) await this.options.releaseUnadopted?.(document);
          return;
        }
        if (document && document.id !== event.documentId) throw new Error('PREVIEW_IDENTITY_CHANGED');
        store.dispatch({ type: 'PREVIEW_RECEIVED', eventId: event.eventId, document, at: Date.now() });
        session.updateLazy(() => sessionContent(store.getSnapshot())); await session.flush();
        if (!this.active()) return;
        await native.ack(event.eventId);
        if (!this.active()) return;
        store.dispatch({ type: 'PREVIEW_ACKED', eventId: event.eventId });
      }
    }).catch(cause => { if (!this.stopped) this.options.onError(cause); }).finally(() => {
      this.running = null;
      if (!this.stopped) this.timer = setTimeout(() => { this.timer = undefined; void this.drain(); }, 2000);
    });
    return this.running;
  }
  private active(): boolean { return !this.stopped && this.options.canRun(); }
  dispose(): void { this.stopped = true; clearTimeout(this.timer); }
}
