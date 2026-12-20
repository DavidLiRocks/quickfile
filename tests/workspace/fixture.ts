import { EditorSelection, EditorState } from '@codemirror/state';
import { SearchQuery } from '@codemirror/search';
import { defaultViewState, type DocumentEntry, type DocumentKind, type ViewState } from '../../src/domain/document';
import { BufferStore } from '../../src/editor/buffers';
import { FormatterClient, type FormatterWorker } from '../../src/formatters/client';
import { LazyFormatterClient } from '../../src/formatters/lazy-client';
import type { FormatRequest } from '../../src/formatters/contracts';
import { DiagnosticStore } from '../../src/app/diagnostic-store';
import { ReadingWorkspace } from '../../src/ui/reading-workspace';
import { MemorySettingsService } from '../../src/ui/reading-preferences';
import { DocumentDialogs } from '../../src/ui/document-dialogs';
import { indexSourceMatches } from '../../src/ui/source-search-task';
import { appI18n } from '../../src/i18n/app';

// This fixture's original assertions use Simplified Chinese labels explicitly.
await appI18n.configure('zh-Hans', ['zh-Hans']);

const buffers = new BufferStore(), diagnostics = new DiagnosticStore();
const entries = new Map<string, DocumentEntry>();
const create = (id: string, kind: DocumentKind, source: string, writable = true, language: 'json' | null = null) => {
  const defaults = defaultViewState(kind);
  const viewState: ViewState = defaults.kind === 'pdf' ? defaults : { ...defaults, mode: kind === 'html' ? 'preview' : kind === 'text' ? 'source' : 'split', wrap: kind !== 'code' };
  const entry: DocumentEntry = { id, kind, language, fileRef: id, registrationId: id, displayName: `${id}.${kind}`, displayPath: `/fixtures/${id}`,
    group: 'reading', addedAt: 1, addedSequence: 1, groupJoinedAt: 1, pinnedAt: null, pinOrder: null, lastActivatedAt: 1, lastActivatedOrder: 1,
    status: 'ready', lastError: null, reloadError: null, viewState, collapsedOutlineIds: new Set() };
  entries.set(id, entry); if (kind !== 'pdf') buffers.open({ documentId: id, kind, language: kind === 'html' ? 'html' : language, bytes: new TextEncoder().encode(source), writable, baseVersion: `base-${id}` });
};
create('md', 'markdown', '# Heading\n\nhello HELLO hello\\n\nbody\n'); create('other', 'markdown', '# Other\nkept\n');
create('code', 'code', '{"b":2,"a":1}', true, 'json'); create('html', 'html', '<pre> sensitive   whitespace </pre><script>window.never=true</script>');
create('ro', 'text', 'read only source', false); create('pdf', 'pdf', '');
create('long', 'code', Array.from({ length: 250 }, (_, i) => `const row${i} = '${'x'.repeat(140)}';`).join('\n'));
const views: { id: string; view: ViewState }[] = [], calls: string[] = [], blocked: string[] = [];
let delayed = false, pendingFormat: { worker: FormatterWorker; request: FormatRequest } | undefined;
const formatter = new FormatterClient(() => {
  const worker: FormatterWorker = { onmessage: null, onerror: null,
    postMessage(request) {
      if (delayed) { pendingFormat = { worker, request }; return; }
      globalThis.queueMicrotask(() => {
        if (request.language === 'html') worker.onmessage?.({ data: { stamp: request.stamp, ok: false, code: 'UNSUPPORTED_STRUCTURE', message: 'protected HTML structure' } } as MessageEvent);
        else worker.onmessage?.({ data: { stamp: request.stamp, ok: true, text: '{\n  "b": 2,\n  "a": 1\n}\n', durationMs: 1 } } as MessageEvent);
      });
    }, terminate() { pendingFormat = undefined; },
  }; return worker;
});
let useRealFormatter = false;
const realFormatter = new LazyFormatterClient();
const root = document.querySelector<HTMLElement>('#root')!;
const settings = new MemorySettingsService();
settings.setSplit({ mode: 'ratio', sourceRatio: .5 });
const workspace = new ReadingWorkspace(root, { buffers, diagnostics, settings, formatter: { format: (request, signal) => (useRealFormatter ? realFormatter : formatter).format(request, signal) },
  actions: { reload: id => { calls.push(`reload:${id}`); }, findPreview: id => { calls.push(`find:${id}`); }, pdf: (id, command, value) => { calls.push(`pdf:${id}:${command}:${value ?? ''}`); } },
  onView: (view, id) => { views.push({ id, view }); entries.set(id, { ...entries.get(id)!, viewState: view }); }, onBlocked: reason => blocked.push(reason),
});
const preview = document.createElement('iframe'); preview.title = 'Isolated author preview'; preview.sandbox.add('allow-scripts'); preview.srcdoc = '<!doctype html><body style="margin:0;height:2000px;background:#fafafa"><h1>Preview</h1><p>Author content</p></body>'; preview.style.cssText = 'display:block;border:0;width:100%;height:100%'; workspace.previewRoot.append(preview);
const dialogs = new DocumentDialogs();
let decision: string | undefined;
const set = (id: string, patch?: Record<string, unknown>) => {
  const entry = entries.get(id)!;
  return workspace.setDocument(patch ? { ...entry, viewState: { ...entry.viewState, ...patch } as ViewState } : entry);
};
set('md');
const harness = { buffers, workspace, settings, diagnostics, entries, views, calls, blocked, dialogs, EditorSelection, set,
  realFormatter: (value = true) => { useRealFormatter = value; },
  largeDocument: (bytes: number, ordinary = false) => { const id = `large-${bytes}-${ordinary}`; if (!entries.has(id)) create(id, 'code', ordinary ? 'const alpha = 1; // needle\n'.repeat(Math.ceil(bytes / 26)).slice(0, bytes) : 'a'.repeat(bytes)); return set(id); },
  measureSearch: async (bytes: number, query: string, ordinary = false) => {
    const text = ordinary ? 'const alpha = 1; // needle\n'.repeat(Math.ceil(bytes / 27)).slice(0, bytes) : 'a'.repeat(bytes);
    const state = EditorState.create({ doc: text }), abort = new AbortController(); let ticks = 0, timer: ReturnType<typeof setTimeout>;
    const tick = () => { ticks++; timer = setTimeout(tick, 0); }; timer = setTimeout(tick, 0);
    const result = await indexSourceMatches(state, new SearchQuery({ search: query, literal: true }), abort.signal); clearTimeout(timer);
    return { bytes, query, count: result?.matches.length, limited: result?.limited, durationMs: result?.durationMs, maxSliceMs: result?.maxSliceMs, ticks };
  },
  get decision() { return decision; },
  leave: (saveState?: 'unknown' | 'pending' | 'uncertain') => { decision = undefined; void dialogs.leave({ intent: { intentId: 'leave', kind: 'remove', targetDocumentIds: ['md'] }, dirty: [{ documentId: 'md', revision: buffers.get('md').revision, byteLength: 5, version: buffers.captureVersion('md') }], names: () => 'draft.md', saveState }).then(result => { decision = result; }); },
  conflict: () => { decision = undefined; void dialogs.conflict({ documentId: 'md', displayName: 'draft.md' }).then(result => { decision = result; }); },
  delayed: (value: boolean) => { delayed = value; },
  finishFormat: () => { const pending = pendingFormat; if (!pending) return; pendingFormat = undefined; pending.worker.onmessage?.({ data: { stamp: pending.request.stamp, ok: true, text: 'STALE FORMAT', durationMs: 1 } } as MessageEvent); },
};
declare global { interface Window { workspaceTest: typeof harness; workspaceReady: boolean } }
window.workspaceTest = harness; window.workspaceReady = true;
