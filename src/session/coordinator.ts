import { ReaderFailure, readerError, type ReaderError } from '../domain/errors';
import { LIMITS } from '../domain/limits';
import { parseSessionSnapshot, type SessionContent, type SessionSnapshot } from './schema';

export interface SessionWriter {
  /** Native must independently reject stale revisions and atomically commit before acknowledging. */
  save(snapshot: SessionSnapshot): Promise<Readonly<{ committedRevision: number }>>;
}

export class SessionCoordinator {
  private revision: number;
  private committed: number;
  private latest: SessionSnapshot | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private requested = false;
  private running: Promise<void> | null = null;
  private flushers = 0;

  constructor(private readonly options: Readonly<{
    writer: SessionWriter;
    initialRevision?: number;
    onError?: (error: ReaderError) => void;
  }>) {
    const initialRevision = options.initialRevision ?? 0;
    if (!Number.isSafeInteger(initialRevision) || initialRevision < 0) throw new RangeError('Invalid session revision');
    this.revision = initialRevision;
    this.committed = initialRevision;
  }

  get latestRevision(): number { return this.revision; }
  get committedRevision(): number { return this.committed; }
  get hasPendingChanges(): boolean { return this.latest !== null; }

  update(content: SessionContent, urgency: 'immediate' | 'view' = 'immediate'): number {
    if (this.revision === Number.MAX_SAFE_INTEGER) throw new RangeError('Session revision exhausted');
    const revision = this.revision + 1;
    // Validate and copy before queuing; caller mutations cannot alter an in-flight write.
    const snapshot = parseSessionSnapshot({ ...content, revision });
    this.latest = snapshot;
    this.revision = revision;
    this.cancelTimer();
    if (urgency === 'immediate' || this.flushers > 0) {
      this.requested = true;
      this.start();
    } else {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.requested = true;
        this.start();
      }, LIMITS.sessionDebounceMs);
    }
    return revision;
  }

  async flush(): Promise<void> {
    this.cancelTimer();
    this.flushers += 1;
    try {
      while (this.latest !== null || this.running !== null) {
        this.requested = true;
        await this.start();
      }
    } finally { this.flushers -= 1; }
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private start(): Promise<void> {
    if (this.running) return this.running;
    const task = Promise.resolve().then(() => this.drain());
    this.running = task;
    void task.then(() => {
      this.running = null;
      if (this.requested && this.latest) this.start();
    }, cause => {
      this.running = null;
      // A failed channel waits for an explicit new update/flush; never spin on a disk error.
      this.requested = false;
      try { this.options.onError?.(cause instanceof ReaderFailure ? cause.error : this.writeFailure().error); }
      catch { /* Reporting failure cannot change pending state. */ }
    });
    return task;
  }

  private async drain(): Promise<void> {
    while (this.latest && (this.requested || this.flushers > 0)) {
      this.requested = false;
      const snapshot = this.latest;
      let reply: Readonly<{ committedRevision: number }>;
      try { reply = await this.options.writer.save(snapshot); }
      catch { throw this.writeFailure(); }
      // A lower acknowledgement is not success. A higher one indicates another writer,
      // which is also a protocol failure; do not claim that our snapshot was committed.
      if (!reply || reply.committedRevision !== snapshot.revision) {
        throw new ReaderFailure(readerError('SESSION_REVISION', 'session-save', { scope: 'session', retryable: true }));
      }
      this.committed = snapshot.revision;
      if (this.latest.revision === snapshot.revision) this.latest = null;
    }
  }

  private writeFailure(): ReaderFailure {
    return new ReaderFailure(readerError('SESSION_WRITE_FAILED', 'session-save', { scope: 'session', retryable: true }));
  }
}
