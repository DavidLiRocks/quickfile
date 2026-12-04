import '../../src/style.css';
import '../../src/app/product-reader.css';
import { AppShell } from '../../src/ui/shell';
import { ReadingWorkspace } from '../../src/ui/reading-workspace';
import { DocumentDialogs } from '../../src/ui/document-dialogs';
import { createDocumentState, DocumentStore } from '../../src/app/document-store';
import { defaultViewState, immutableIds, type DocumentEntry } from '../../src/domain/document';
import { BufferStore } from '../../src/editor/buffers';
import { DiagnosticStore } from '../../src/app/diagnostic-store';
import { SettingsService } from '../../src/settings/service';
import { bindSettingsEnvironment } from '../../src/settings/environment';
import { appI18n } from '../../src/i18n/app';
import { DEFAULT_SETTINGS } from '../../src/contracts/v03';
import { SettingsDialog } from '../../src/settings/dialog';
import { PreviewFindPanel } from '../../src/search/panel';
import type { PreviewSearchTarget } from '../../src/search/contracts';
import type { FormatRequest, FormatReply } from '../../src/formatters/contracts';
const settings = new SettingsService({ read: async () => ({ value: DEFAULT_SETTINGS, writable: true, diagnostics: [] }),
  write: async request => ({ ...request.value, revision: request.expectedRevision + 1 }) }, { value: DEFAULT_SETTINGS, writable: true, diagnostics: [] });
bindSettingsEnvironment(settings, ['en']);
const entries: DocumentEntry[] = Array.from({ length: 1000 }, (_, i) => ({
  id: `d${i}`, fileRef: `r${i}`, registrationId: `r${i}`, kind: 'markdown', language: null,
  displayName: i === 0 ? 'Save.md' : `作者 ${i}.md`, displayPath: `/author/Save/${i}.md`, group: i < 100 ? 'pinned' : 'reading',
  addedAt: 1, addedSequence: i + 1, groupJoinedAt: 1, pinnedAt: i < 100 ? 1 : null, pinOrder: i < 100 ? i + 1 : null,
  lastActivatedAt: 0, lastActivatedOrder: 0, status: 'ready', lastError: null, reloadError: null,
  viewState: { ...defaultViewState('markdown'), mode: 'split' } as DocumentEntry['viewState'], collapsedOutlineIds: immutableIds(),
}));
const store = new DocumentStore(createDocumentState(entries, 'd0'));
const root = document.querySelector<HTMLElement>('#app')!;
const shell = new AppShell(root, { open() {}, activate(documentId) { store.dispatch({ type: 'ACTIVATE', documentId, at: 1 }); },
  adjacent(direction) { store.dispatch({ type: 'NAVIGATE_ADJACENT', direction, at: 1 }); shell.ensureDocumentVisible(store.getSnapshot().activeDocumentId); },
  move(target) { store.dispatch({ type: 'MOVE_DOCUMENT', ...target, at: 1 }); }, pin(documentId) { store.dispatch({ type: 'TOGGLE_PIN', documentId, at: 1 }); },
  close(documentId) { store.dispatch({ type: 'CLOSE', documentId, at: 1 }); }, reload() {}, reselect() {},
  layout(layout) { store.dispatch({ type: 'LAYOUT_CHANGED', layout }); }, navigate() {}, collapse() {}, fullscreen() {},
});
store.subscribe(state => shell.render(state)); shell.setInitialized(true); shell.render(store.getSnapshot());
shell.setOutline([{ id: 'root', label: '作者 Heading', level: 1, target: { kind: 'markdown', blockId: 'root', sourceLine: 0 }, children: [
  { id: 'child', label: 'Save', level: 2, target: { kind: 'markdown', blockId: 'child', sourceLine: 1 }, children: [] },
] }]);
const buffers = new BufferStore(); buffers.open({ documentId: 'd0', kind: 'markdown', bytes: new TextEncoder().encode('# 作者 Heading\n\nAuthor content Save.md\n'), baseVersion: 'disk-original', writable: true });
const diagnostics = new DiagnosticStore();
let activity = 0, pendingFormat: { request: FormatRequest; resolve(value: FormatReply): void; reject(cause: Error): void } | undefined;
const workspace = new ReadingWorkspace(shell.rendererRoot, { buffers, settings, diagnostics,
  formatter: { format: request => new Promise<FormatReply>((resolve, reject) => { pendingFormat = { request, resolve, reject }; }) }, actions: { save() {}, reload() {}, findPreview() {} }, onView() {}, onSourceActivity() { activity++; },
});
shell.setReaderFeedback({ notice: message => workspace.showFeedback(message), diagnostic: error => diagnostics.add({ documentId: 'd0', category: 'read', code: error.code, message: error.messageKey, severity: 'error' }), closeLayer: () => workspace.closeTopLayer() });
workspace.setDocument(entries[0]);
const author = document.createElement('iframe'); author.title = 'Author fixture'; author.sandbox.add('allow-same-origin');
author.style.cssText = 'display:block;width:100%;height:100%;border:0'; author.srcdoc = '<!doctype html><body dir="rtl" style="background:rgb(13,37,61);color:rgb(200,180,160);height:1800px"><h1>作者 Author Save.md</h1><p>正文 remains original /author/path</p></body>'; workspace.previewRoot.append(author);
const dialog = new SettingsDialog({ parent: root, settings, i18n: appI18n, beforeOpen: async () => {}, modalChanged() {}, fallbackFocus: () => root.querySelector('.sidebar') });
const documents = new DocumentDialogs();
const previewFind = new PreviewFindPanel(document.body, { i18n: appI18n });
const searchTarget: PreviewSearchTarget = { scope: 'preview', stamp: { documentId: 'd0', rendererGeneration: 1, bufferRevision: 0, requestId: 'preview-test' }, clear() {}, async navigate() { return { accepted: true }; }, async search(query) {
  return { stamp: { documentId: 'd0', rendererGeneration: 1, bufferRevision: 0, requestId: query.requestId }, scope: 'preview', requestId: query.requestId,
    query: query.text, caseSensitive: query.caseSensitive, matches: [{ id: 0, location: { kind: 'text', from: 0, to: 6 } }], status: 'ok', truncated: false, searchedUnits: 6, totalUnits: 6 };
} };
Object.assign(window, { m034ui: { settings, shell, workspace, buffers, store, dialog, documents, i18n: appI18n,
  previewFind: () => previewFind.open(searchTarget),
  formatTest: {
    start() {
      if (!buffers.has('code')) buffers.open({ documentId: 'code', kind: 'code', language: 'json', writable: true, baseVersion: 'code-base', bytes: new TextEncoder().encode('{"a":1}') });
      workspace.setDocument({ ...entries[0], id: 'code', kind: 'code', language: 'json', viewState: { ...defaultViewState('code'), mode: 'source' } as DocumentEntry['viewState'] });
      void workspace['formatSource']();
    },
    finish(fail = false) { const pending = pendingFormat!; pendingFormat = undefined; if (fail) pending.reject(Error('test format failure')); else pending.resolve({ stamp: pending.request.stamp, ok: true, text: '{\n  "a": 1\n}', durationMs: 1 }); },
    cancel() { workspace.setDocument(entries[0]); },
    state: () => ({ formatting: workspace.isFormatting('code'), other: workspace.isFormatting('d0'), activity }),
  },
  state: () => ({ text: buffers.get('d0').state.doc.toString(), revision: buffers.get('d0').revision, dirty: buffers.get('d0').dirty, base: buffers.get('d0').baseVersion, selection: buffers.get('d0').state.selection.main.toJSON() }),
} });
