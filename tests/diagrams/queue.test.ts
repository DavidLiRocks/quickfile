import { describe, expect, it } from 'vitest';
import { DiagramQueue, type DiagramTask } from '../../src/renderers/diagrams/queue';

const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
describe('serial visible scheduling window', () => {
  it('holds at most 20 pending tasks but refills through a 70-diagram document', async () => {
    const done = new Set<string>(); const order: number[] = []; let inflight = 0, peak = 0;
    const tasks: DiagramTask[] = Array.from({ length: 70 }, (_, i) => ({ key: String(i), priority: 1, order: i,
      async run() { peak = Math.max(peak, ++inflight); order.push(i); await Promise.resolve(); inflight--; done.add(String(i)); } }));
    const queue = new DiagramQueue(() => queue.reconcile(tasks.filter(task => !done.has(task.key))));
    queue.reconcile(tasks); expect(queue.snapshot().pending).toBe(20); expect(order).toEqual([]);
    for (let i = 0; i < 80; i++) { await tick(); expect(queue.snapshot().pending).toBeLessThanOrEqual(20); }
    expect(order).toEqual(Array.from({ length: 70 }, (_, i) => i)); expect(peak).toBe(1); queue.dispose();
  });
  it('replaces stale window entries and promotes navigation without preempting an active layout', async () => {
    const first = deferred(); const started: string[] = [];
    const task = (key: string, priority = 1, order = 0): DiagramTask => ({ key, priority, order,
      async run() { started.push(key); if (key === 'active') await first.promise; } });
    const queue = new DiagramQueue(() => queue.reconcile([]));
    queue.reconcile([task('active')]); await tick();
    queue.reconcile([task('visible', 1, 1), task('outline-target', 0, 70)]);
    expect(queue.snapshot().keys).toEqual(['outline-target', 'visible']); expect(started).toEqual(['active']);
    // Refill is the owner's current candidate scan, not the former window.
    queue.reconcile([task('outline-target', 0, 70)]); first.resolve(); await tick();
    expect(queue.snapshot().pending).toBe(0); expect(started).toEqual(['active']); queue.dispose();
  });
  it('starts a promoted target before other visible tasks', async () => {
    const started: string[] = []; const done = new Set<string>();
    const tasks = ['a', 'b', 'target'].map((key, order): DiagramTask => ({ key, priority: key === 'target' ? 0 : 1, order,
      async run() { started.push(key); done.add(key); } }));
    const queue = new DiagramQueue(() => queue.reconcile(tasks.filter(task => !done.has(task.key))));
    queue.reconcile(tasks); await tick(); await tick(); expect(started).toEqual(['target', 'a', 'b']); queue.dispose();
  });
  it('aborts active work but retains the slot until a noninterruptible operation settles', async () => {
    const first = deferred(); let signal!: AbortSignal; const started: string[] = [];
    const queue = new DiagramQueue(() => {});
    queue.reconcile([{ key: 'old-generation', priority: 1, order: 0, async run(s) { signal = s; started.push('old'); await first.promise; } }]);
    await tick(); queue.cancel('old-generation');
    queue.reconcile([{ key: 'new-generation', priority: 0, order: 1, async run() { started.push('new'); } }]);
    await tick(); expect(signal.aborted).toBe(true); expect(started).toEqual(['old']); expect(queue.snapshot().active).toBe(1);
    first.resolve(); await tick(); expect(started).toEqual(['old', 'new']); queue.dispose();
  });
  it('drops cancelled pending tasks, deduplicates keys, and pauses all new layouts in background', async () => {
    const started: string[] = []; const queue = new DiagramQueue(() => {});
    const task = (key: string): DiagramTask => ({ key, priority: 1, order: 0, async run() { started.push(key); } });
    queue.setPaused(true); queue.reconcile([task('a'), task('a'), task('b')]); queue.cancel('a'); await tick();
    expect(started).toEqual([]); expect(queue.snapshot().pending).toBe(1);
    queue.setPaused(false); await tick(); expect(started).toEqual(['b']); queue.dispose();
  });
  it('releases the slot after failures, and dispose cancels before a deferred start', async () => {
    const signals: AbortSignal[] = []; let next = false;
    const queue = new DiagramQueue(() => {});
    queue.reconcile([{ key: 'broken', priority: 1, order: 0, async run(signal) { signals.push(signal); throw Error('broken'); } },
      { key: 'next', priority: 1, order: 1, async run() { next = true; } }]);
    await tick(); expect(next).toBe(true); expect(queue.snapshot().active).toBe(0); queue.dispose();
    const later = new DiagramQueue(() => {}); let ran = false;
    later.reconcile([{ key: 'pending', priority: 0, order: 0, async run() { ran = true; } }]); later.dispose(); await tick(); expect(ran).toBe(false);
  });
});
