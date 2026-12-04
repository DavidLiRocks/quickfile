import '../../../src/style.css';
import { invoke } from '@tauri-apps/api/core';
import { AppController } from '../../../src/app/controller';
import { TextSession } from '../../../src/app/text-session';
import { nativeClient } from '../../../src/native/client';
import { desktopClient } from '../../../src/native/desktop-client';
import { createTextNativeClient } from '../../../src/native/text-client';
import { nativeDocumentSource } from '../../../src/app/native-document-source';
import { RendererRegistry } from '../../../src/app/renderer-registry';
import { registerProductRenderers } from '../../../src/app/product-renderers';
import { createBulkOpenEntry } from '../../../src/native/bulk-open-client';
import { createActiveDocumentClient } from '../../../src/native/active-document-client';

interface Expected { name: string; headings: number; tables: number; math: number; diagrams: number; images: number; textLength: number }
const expected: Expected[] = JSON.parse(import.meta.env.VITE_QF_DOCUMENT_EXPECTATIONS ?? '[]');
const result: { status: string; documents: Record<string, unknown>[]; error?: string } = { status: 'started', documents: [] };
const registry = new RendererRegistry(), textClient = createTextNativeClient();
const source = nativeDocumentSource(nativeClient, error => app.shell.showError(error));
const app = new AppController(document.querySelector('#app')!, nativeClient, registry, source, { bulk: createBulkOpenEntry(), editing: { textClient, desktop: desktopClient, activeClient: createActiveDocumentClient() } });
registerProductRenderers(registry, nativeClient, source, app.commands, context => app.isRendererInteractive(context.documentId, context.generation), { showPdfControls: false });
const reporter = new TextSession({ client: textClient, entryFor: id => app.getSnapshot().documents.find(entry => entry.id === id) });
const until = async <T>(read: () => T | Promise<T>): Promise<NonNullable<T>> => {
  const start = Date.now();
  while (Date.now() - start < 25_000) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw Error('NATIVE_DOCUMENT_TIMEOUT');
};
function check(condition: unknown, message: string): void { if (!condition) throw Error(message); }
async function report() {
  const entry = app.getSnapshot().documents.find(entry => entry.displayName === 'preview-check-report.json');
  if (!entry) throw Error('REPORT_NOT_REGISTERED');
  await reporter.ensure(entry, app.getSnapshot().generation);
  const buffer = reporter.buffers.get(entry.id), change = reporter.buffers.apply(entry.id, { changes: { from: 0, to: buffer.state.doc.length, insert: JSON.stringify(result, null, 2) } });
  check(change.accepted && (await reporter.save(entry.id)).status === 'committed', 'REPORT_SAVE_FAILED');
}
async function run() {
  await invoke('show_main_window', { theme: 'light' }); await app.initialize();
  await until(() => expected.length === 7 && expected.every(input => app.getSnapshot().documents.some(entry => entry.displayName === input.name)));
  for (const input of expected) {
    const entry = app.getSnapshot().documents.find(entry => entry.displayName === input.name)!;
    await app.activate(entry.id); await until(() => !app.getSnapshot().pending && app.isInteractive(entry.id, app.getSnapshot().generation));
    await until(() => document.querySelector('.qf-md-preview-content')); await document.fonts.ready;
    const root = document.querySelector('.qf-md-preview-content')!, editing = app.editing!;
    const actual = { name: input.name, headings: root.querySelectorAll('h1,h2,h3,h4,h5,h6').length, tables: root.querySelectorAll('table').length,
      math: root.querySelectorAll('[data-qf-math]').length, mathErrors: root.querySelectorAll('.katex-error,.qf-md-math-error').length, diagrams: 0, images: 0, textLength: editing.session.buffers.get(entry.id).state.doc.length };
    for (let index = 0; index < input.diagrams; index++) {
      const block = root.querySelectorAll<HTMLElement>('.qf-diagram')[index]!;
      document.querySelector('.qf-md-preview')!.dispatchEvent(new Event('wheel')); block.scrollIntoView({ block: 'center' });
      await until(() => block.dataset.diagramState === 'ready' && block.querySelector('img')!.naturalWidth > 0); actual.diagrams++;
    }
    const images = [...root.querySelectorAll<HTMLImageElement>('p > img')];
    for (const image of images) { await until(() => image.src.startsWith('blob:')); await image.decode(); check(image.naturalWidth > 0, 'IMAGE_DECODE_FAILED'); actual.images++; }
    for (const key of ['headings', 'tables', 'math', 'diagrams', 'images', 'textLength'] as const) check(actual[key] === input[key], `${input.name}: ${key}: ${actual[key]} != ${input[key]}`);
    check(actual.mathErrors === 0, 'MATH_ERROR'); check(!editing.session.buffers.get(entry.id).dirty, 'SOURCE_DIRTY');
    check(editing.diagnostics.list(entry.id).length === 0, JSON.stringify(editing.diagnostics.list(entry.id)));
    const preview = root.parentElement!; preview.dispatchEvent(new Event('wheel')); preview.scrollTop = preview.scrollHeight;
    check(Math.abs(preview.scrollTop - Math.max(0, preview.scrollHeight - preview.clientHeight)) < 2, 'EOF_UNREACHABLE');
    result.documents.push(actual); await report();
  }
  result.status = 'passed'; await reporter.flushOwnership(); await app.flush(); await report();
}
void run().catch(async error => { result.status = 'failed'; result.error = String(error); await report().catch(() => {}); });
