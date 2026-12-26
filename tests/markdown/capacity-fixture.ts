import { denseMarkdown } from './dense';
import { createMarkdownAdapter, type MarkdownAdapter } from '../../src/renderers/markdown';
import { defaultViewState } from '../../src/domain/document';
import { ReaderFailure } from '../../src/domain/errors';

type Sample = 'dense' | 'lines' | 'bytes' | 'bounded' | 'code' | 'plain';
const root = document.querySelector<HTMLElement>('#reader')!;
const status = document.querySelector<HTMLOutputElement>('#status')!;
let current: MarkdownAdapter | undefined, generation = 0, complete: Promise<void> = Promise.resolve();
let ticks = 0, maxGap = 0, tickTime = performance.now();
let phase = 'idle', preparedMs = 0, mountedMs = 0, error: string | null = null, detail: unknown = null;
const interruptions: string[] = [];
const timer = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - tickTime); tickTime = now; ticks++; }, 20);
function source(sample: Sample): string {
  if (sample === 'dense') return denseMarkdown();
  if (sample === 'lines') return Array.from({ length: 50_000 }, (_, i) => i === 0 ? '# Line limit' : i === 49_999 ? 'End line limit' : '').join('\n');
  if (sample === 'bytes') return '# Byte limit\n' + 'x'.repeat(5 * 1024 * 1024 - '# Byte limit\n'.length);
  if (sample === 'code') return '# Code limit\n\n```text\n' + 'x'.repeat(131_072) + '\n```';
  if (sample === 'bounded') {
    const head = '# Bounded exact byte limit\n\n', block = 'word '.repeat(1000) + '\n\n';
    const left = 5 * 1024 * 1024 - head.length;
    return head + block.repeat(Math.floor(left / block.length)) + 'word '.repeat(Math.ceil((left % block.length) / 5)).slice(0, left % block.length);
  }
  return '# Ordinary document\n\n' + 'long-source-line-'.repeat(1500);
}
async function start(sample: Sample): Promise<void> {
  if (phase === 'prepare' || phase === 'mount') interruptions.push(phase);
  const run = ++generation;
  await current?.dispose(); root.replaceChildren();
  const adapter = current = createMarkdownAdapter();
  phase = 'prepare'; status.value = phase; error = null; detail = null; preparedMs = mountedMs = 0;
  ticks = 0; maxGap = 0; tickTime = performance.now();
  const bytes = new TextEncoder().encode(source(sample));
  const context = { documentId: 'capacity', generation: run, signal: new AbortController().signal, resources: { own() {}, async dispose() {} }, publish() {} };
  const before = performance.now();
  try {
    await adapter.prepare({ documentId: 'capacity', kind: 'markdown', readToken: 'authorized-capacity', sizeBytes: bytes.length, modifiedMs: 1, resourceRootLabel: 'capacity',
      async readRange(offset, count, signal) { signal.throwIfAborted(); return bytes.slice(offset, offset + count).buffer; } }, context);
    preparedMs = performance.now() - before; if (generation !== run) return;
    phase = 'mount'; status.value = phase;
    const mounting = performance.now(); await adapter.mount(root); await adapter.restore(defaultViewState('markdown')); mountedMs = performance.now() - mounting;
    if (generation === run) { phase = 'ready'; status.value = phase; }
  } catch (cause) {
    if (generation !== run) return;
    error = cause instanceof ReaderFailure ? cause.error.code : cause instanceof Error ? cause.name : 'unknown';
    detail = cause instanceof ReaderFailure ? cause.error.detail : null;
    phase = 'error'; status.value = phase; await adapter.dispose();
  }
}
const api = {
  ready: true,
  start(sample: Sample) { complete = start(sample); },
  async done() { await complete; },
  stats: () => ({ phase, ticks, maxGap, preparedMs, mountedMs, error, detail, interruptions }),
  async cancel() { generation++; await current?.dispose(); phase = 'cancelled'; status.value = phase; },
};
document.querySelector('#cancel')!.addEventListener('click', () => { void api.cancel(); });
document.querySelector('#other')!.addEventListener('click', () => { api.start('plain'); });
window.addEventListener('pagehide', () => { clearInterval(timer); void current?.dispose(); });
declare global { interface Window { markdownCapacityFixture: typeof api } }
window.markdownCapacityFixture = api;
