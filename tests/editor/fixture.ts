import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { BufferStore } from '../../src/editor/buffers';
import { EditorHost, readonlyExtensions } from '../../src/editor/host';
import { languageExtensions } from '../../src/editor/languages';
import { FormatterClient } from '../../src/formatters/client';
import { type FormatLanguage, type FormatRequest } from '../../src/formatters/contracts';
import { samples, benchmarkSample } from './samples';
import './preflight.css';

const store = new BufferStore(), formatter = new FormatterClient();
const status = document.querySelector<HTMLElement>('#status')!;
let active = 'a', language: FormatLanguage = 'json', requestId = 0;
const initialExtensions = await languageExtensions(language);
store.open({ documentId: 'a', bytes: new TextEncoder().encode(samples.json), baseVersion: 'preflight-a', kind: 'code', language: 'json', writable: true, extensions: initialExtensions });
store.open({ documentId: 'b', bytes: new TextEncoder().encode('\uFEFF中文\r\n第二行\n第三行\r末行😀'), baseVersion: 'preflight-b', writable: true });
const host = new EditorHost(store, active, document.querySelector<HTMLElement>('#editor')!, result => { status.textContent = result.accepted ? `${active}: revision ${store.get(active).revision} / dirty ${store.get(active).dirty}` : result.reason; });
let reader: EditorView | undefined;
const select = document.querySelector<HTMLSelectElement>('#language')!;
for (const value of Object.keys(samples)) { const option = document.createElement('option'); option.value = value; option.textContent = value; select.append(option); }
async function reset(text: string, nextLanguage: FormatLanguage, id = `sample-${++requestId}`) {
  if (store.composing) throw new Error('COMPOSING');
  formatter.dispose(); language = nextLanguage; select.value = language;
  const extensions = await languageExtensions(language);
  store.open({ documentId: id, bytes: new TextEncoder().encode(text), baseVersion: 'preflight', kind: nextLanguage === 'html' ? 'html' : 'code', language: nextLanguage, writable: true, extensions });
  active = id; host.switchDocument(active); return id;
}
function request(text: string, nextLanguage = language): FormatRequest {
  return { stamp: { documentId: active, bufferRevision: store.get(active).revision, rendererGeneration: 1, requestId: String(++requestId) }, language: nextLanguage, text };
}
async function runFormat(source: boolean) {
  const snapshot = store.capturePreview(active);
  const reply = await formatter.format(request(snapshot.text));
  if (reply.stamp.documentId !== active || reply.stamp.bufferRevision !== store.get(active).revision) { status.textContent = '内容已变化，请重试格式化'; return reply; }
  async function render(text: string) {
    const extensions = await languageExtensions(language);
    if (reply.stamp.documentId !== active || reply.stamp.bufferRevision !== store.get(active).revision) return;
    reader?.destroy(); reader = new EditorView({ parent: document.querySelector<HTMLElement>('#reader')!, state: EditorState.create({ doc: text, extensions: [lineNumbers(), ...readonlyExtensions(), ...extensions] }) });
  }
  if (!reply.ok) { await render(snapshot.text); status.textContent = `${reply.code}: ${reply.message}`; return reply; }
  if (source) { const result = store.formatSource(active, reply.stamp.bufferRevision, reply.text); host.refresh(); status.textContent = result.accepted ? '源文已格式化（未保存）' : result.reason; }
  else {
    await render(reply.text);
    status.textContent = `预览: ${reply.durationMs.toFixed(1)} ms`;
  }
  return reply;
}
document.querySelector('#sample')!.addEventListener('click', () => { void reset(samples[select.value as FormatLanguage], select.value as FormatLanguage); });
document.querySelector('#other')!.addEventListener('click', () => { const id = active === 'b' ? 'a' : 'b'; if (host.switchDocument(id)) active = id; });
document.querySelector('#undo')!.addEventListener('click', () => { store.undo(active); host.refresh(); });
document.querySelector('#redo')!.addEventListener('click', () => { store.redo(active); host.refresh(); });
document.querySelector('#format')!.addEventListener('click', () => { void runFormat(true); });
document.querySelector('#preview')!.addEventListener('click', () => { void runFormat(false); });
document.querySelector('#cancel')!.addEventListener('click', () => formatter.dispose());

// Only this dedicated fixture exposes the harness; production entries import none of it.
const harness = { store, host, formatter, samples, benchmarkSample, reset, request, runFormat, get active() { return active; },
  format: (text: string, nextLanguage: FormatLanguage) => formatter.format(request(text, nextLanguage)),
  state: () => ({ text: store.get(active).state.doc.toString(), revision: store.get(active).revision, dirty: store.get(active).dirty, bytes: store.get(active).byteLength, lines: store.get(active).state.doc.lines }),
  saveBytes: () => {
    const snapshot = store.captureSave(active);
    try { return Array.from(snapshot.bytes); }
    finally { store.releaseSave(snapshot); }
  },
  edit: (from: number, to: number, insert: string) => { const result = store.apply(active, { changes: { from, to, insert } }); host.refresh(); return result; },
  async blockedDeadline() {
    let terminated = 0;
    const client = new FormatterClient(() => { const worker = new Worker(new URL('./stall.worker.ts', import.meta.url), { type: 'module' }); const terminate = worker.terminate.bind(worker); worker.terminate = () => { terminated++; terminate(); }; return worker; });
    const started = performance.now(); const reply = await client.format(request('x=1', 'python')); client.dispose();
    return { reply, elapsed: performance.now() - started, terminated };
  },
  async cancelWasm(nextLanguage: 'python' | 'go') {
    let terminated = 0;
    const client = new FormatterClient(() => { const worker = new Worker(new URL('../../src/formatters/format.worker.ts', import.meta.url), { type: 'module' }); const terminate = worker.terminate.bind(worker); worker.terminate = () => { terminated++; terminate(); }; return worker; });
    const warm = await client.format(request(samples[nextLanguage], nextLanguage));
    if (!warm.ok) return { warm, terminated, result: warm };
    const text = nextLanguage === 'python' ? ('x=[' + '1,'.repeat(1000) + ']\n').repeat(2000) : 'package main\nvar rows=[]int{\n' + '1,'.repeat(2_000_000) + '\n}';
    const controller = new AbortController(); const task = client.format(request(text, nextLanguage), controller.signal); setTimeout(() => controller.abort(), 10);
    const result = await task; client.dispose(); return { warm, result, terminated };
  },
};
declare global { interface Window { frontendPreflight: typeof harness; frontendReady: boolean } }
window.frontendPreflight = harness; window.frontendReady = true; status.textContent = '已就绪；真实 IME / WKWebView 待人工验证';
