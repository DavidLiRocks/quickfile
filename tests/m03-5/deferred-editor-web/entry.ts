import '../../../src/style.css';
import { EditorState, EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { BufferStore } from '../../../src/editor/buffers';
import { languageExtensions } from '../../../src/editor/languages';
import { defaultViewState, type DocumentEntry, type ViewState } from '../../../src/domain/document';
import { ReadingWorkspace } from '../../../src/ui/reading-workspace';
import { MemorySettingsService } from '../../../src/ui/reading-preferences';
import { appTheme } from '../../../src/settings/environment';
import { appI18n, uiText } from '../../../src/i18n/app';
import type { MessageKey } from '../../../src/i18n/catalogs';
import type { FormatReply, FormatRequest } from '../../../src/formatters/contracts';

await appI18n.configure('en', ['en']);
const buffers = new BufferStore(), entries = new Map<string, DocumentEntry>();
const originals = new Map<string, string>(), initialStates = new Map<string, EditorState>();
const calls: string[] = [], edits: unknown[] = [], blocked: string[] = [];
const text = Array.from({ length: 220 }, (_, line) => `line ${line}: hello ${'long source '.repeat(24)}`).join('\n');
for (const id of [...Array.from({ length: 16 }, (_, i) => `md${i}`), 'code', 'text', 'html', 'readonly']) {
  const kind = id.startsWith('md') ? 'markdown' : id === 'readonly' ? 'text' : id as 'code' | 'text' | 'html';
  const language = kind === 'code' ? 'json' : null;
  const source = kind === 'html' ? '<p>hello HTML</p>' : kind === 'code' ? '{"value":1}' : text;
  originals.set(id, source);
  const viewState = { ...defaultViewState(kind), wrap: false, ...('sourceLine' in defaultViewState(kind)
    ? { sourceLine: 64, sourceLineRatio: .4, sourceX: 87, driver: 'preview', syncEnabled: false } : {}) } as ViewState;
  entries.set(id, { id, kind, language, fileRef: `ref-${id}`, registrationId: `owner-${id}`, displayName: id,
    displayPath: `/component/${id}`, group: 'reading', addedAt: 1, addedSequence: 1, groupJoinedAt: 1,
    pinnedAt: null, pinOrder: null, lastActivatedAt: 1, lastActivatedOrder: 1, status: 'ready',
    lastError: null, reloadError: null, collapsedOutlineIds: new Set(), viewState });
  buffers.open({ documentId: id, kind, language, bytes: new TextEncoder().encode(source), baseVersion: `base-${id}`,
    writable: id !== 'readonly', extensions: await languageExtensions(kind === 'html' ? 'html' : language ?? 'text') });
  buffers.apply(id, { selection: EditorSelection.range(3, 8) }); initialStates.set(id, buffers.get(id).state);
}
let delayFormat = false, pending: { request: FormatRequest; resolve(reply: FormatReply): void } | undefined;
const settings = new MemorySettingsService();
const workspace = new ReadingWorkspace(document.querySelector('#root')!, { buffers, settings,
  formatter: { format(request) { calls.push(`format:${request.stamp.documentId}`); if (delayFormat) return new Promise(resolve => { pending = { request, resolve }; });
    return Promise.resolve({ stamp: request.stamp, ok: true, text: '{\n  "value": 1\n}\n', durationMs: 0 }); } },
  actions: { save(id) { calls.push(`save:${id}`); }, reload(id) { calls.push(`reload:${id}`); }, findPreview(id) { calls.push(`find:${id}`); } },
  onView(viewState, id) { entries.set(id, { ...entries.get(id)!, viewState }); },
  onEdit(result, id) { edits.push({ result, id }); }, onBlocked(reason) { blocked.push(reason); },
});
const preview = document.createElement('div'); preview.textContent = 'Real component preview placeholder'; workspace.previewRoot.append(preview);
const show = (id: string, patch: Record<string, unknown> = {}) => {
  const entry = { ...entries.get(id)!, viewState: { ...entries.get(id)!.viewState, ...patch } as ViewState };
  const result = workspace.setDocument(entry); if (result.accepted) entries.set(id, entry); return result;
};
const tool = (key: MessageKey) => {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button[data-label]')].find(node => node.dataset.label === uiText(key));
  if (!button || button.disabled || button.hidden) throw Error(`UNAVAILABLE_TOOL:${key}`);
  if (button.closest('[hidden]')) document.querySelector<HTMLButtonElement>('.rw-toolbar-end button[aria-haspopup="menu"]')!.click();
  button.click();
};
const ids = new WeakMap<EditorView, number>(); let identity = 0;
const snapshot = () => {
  const host = workspace.editor, id = workspace.documentId;
  if (host.mounted && !ids.has(host.view)) ids.set(host.view, ++identity);
  return { mounted: host.mounted, id, physicalId: host.documentId, viewIdentity: host.mounted ? ids.get(host.view) : null,
    count: document.querySelectorAll('.rw-source .cm-editor').length, view: workspace.captureView(),
    state: id ? { text: buffers.get(id).state.doc.toString(), selection: buffers.get(id).state.selection.toJSON(),
      revision: buffers.get(id).revision, baseVersion: buffers.get(id).baseVersion, dirty: buffers.get(id).dirty } : null,
    geometry: host.sourceViewport.geometry(), sourceLine: host.mounted ? host.sourceViewport.yToLine(host.sourceViewport.geometry().scrollTop) : null,
    readonly: host.mounted ? host.view.state.facet(EditorState.readOnly) : null,
    wrap: host.mounted ? host.view.lineWrapping : null, dark: host.mounted ? host.view.state.facet(EditorView.darkTheme) : null };
};
show('md0');
const testing = { buffers, workspace, entries, calls, edits, blocked, show, tool, snapshot, originals, initialStates, appTheme,
  mode(mode: 'source' | 'preview' | 'split') { tool(`mode.${mode}`); },
  delayFormat() { delayFormat = true; }, finishFormat() { pending?.resolve({ stamp: pending.request.stamp, ok: true, text: 'STALE_FORMAT', durationMs: 0 }); pending = undefined; },
};
declare global { interface Window { deferredEditorTest: typeof testing } }
window.deferredEditorTest = testing;
