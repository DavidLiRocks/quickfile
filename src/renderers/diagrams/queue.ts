export interface DiagramTask {
  readonly key: string;
  /** Navigation first (0), then visible tasks (1). Offscreen tasks are not candidates. */
  readonly priority: number;
  readonly order: number;
  run(signal: AbortSignal): Promise<void>;
}

/** A bounded scheduling window, not a cap on the document's lazy placeholders. */
export class DiagramQueue {
  private pending: DiagramTask[] = [];
  private active?: { task: DiagramTask; abort: AbortController };
  private scheduled = false;
  private paused = false;
  private disposed = false;
  readonly windowSize: number;

  constructor(private readonly refill: () => void, windowSize = 20) {
    this.windowSize = Math.max(1, Math.min(20, Math.floor(windowSize) || 20));
  }
  reconcile(candidates: readonly DiagramTask[]): void {
    if (this.disposed) return;
    const unique = new Map<string, DiagramTask>();
    for (const task of candidates) if (task.key !== this.active?.task.key) unique.set(task.key, task);
    this.pending = [...unique.values()].sort((a, b) => a.priority - b.priority || a.order - b.order).slice(0, this.windowSize);
    this.schedule();
  }
  cancel(key: string): void {
    this.pending = this.pending.filter(task => task.key !== key);
    if (this.active?.task.key === key) this.active.abort.abort();
  }
  setPaused(paused: boolean): void { this.paused = paused; if (!paused) this.schedule(); }
  snapshot(): Readonly<{ active: number; pending: number; keys: readonly string[] }> {
    return { active: this.active ? 1 : 0, pending: this.pending.length, keys: this.pending.map(task => task.key) };
  }
  dispose(): void {
    this.disposed = true; this.pending = []; this.active?.abort.abort();
  }
  private schedule(): void {
    if (this.scheduled || this.disposed || this.paused || this.active || !this.pending.length) return;
    this.scheduled = true;
    queueMicrotask(() => { this.scheduled = false; this.pump(); });
  }
  private pump(): void {
    if (this.disposed || this.paused || this.active) return;
    const task = this.pending.shift(); if (!task) return;
    const active = this.active = { task, abort: new AbortController() };
    // An abort does not free the slot until the underlying operation settles.
    // Removing a DOM frame is cleanup; it is not a claim of hard interruption.
    void Promise.resolve().then(() => {
      if (!active.abort.signal.aborted) return task.run(active.abort.signal);
    }).catch(() => undefined).finally(() => {
      if (this.active === active) this.active = undefined;
      if (!this.disposed) { this.refill(); this.schedule(); }
    });
  }
}
