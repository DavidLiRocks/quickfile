import '../../../src/style.css';
import { BufferStore } from '../../../src/editor/buffers';
import { ReadingWorkspace } from '../../../src/ui/reading-workspace';
import { defaultViewState, type DocumentEntry, type ViewState } from '../../../src/domain/document';
import { MemorySettingsService } from '../../../src/ui/reading-preferences';
import { appI18n, uiText } from '../../../src/i18n/app';
import type { MessageKey } from '../../../src/i18n/catalogs';
await appI18n.configure('en', ['en']);
const buffers = new BufferStore(), entries = new Map<string, DocumentEntry>(), calls: string[] = [];
for (const id of ['first', 'other', 'readonly']) {
  const viewState = { ...defaultViewState('markdown'), mode: 'preview' } as ViewState;
  entries.set(id, { id, kind: 'markdown', language: null, displayName: id, displayPath: '/' + id, fileRef: id, registrationId: id,
    group: 'reading', addedAt: 1, addedSequence: 1, groupJoinedAt: 1, pinnedAt: null, pinOrder: null,
    lastActivatedAt: 1, lastActivatedOrder: 1, status: 'ready', lastError: null, reloadError: null, collapsedOutlineIds: new Set(), viewState });
  buffers.open({ documentId: id, kind: 'markdown', language: null, bytes: new TextEncoder().encode('hello HELLO hello\nbody'), writable: id !== 'readonly', baseVersion: 'base-' + id });
}
const workspace = new ReadingWorkspace(document.querySelector('#root')!, { buffers, settings: new MemorySettingsService(),
  formatter: { async format() { throw Error('not part of this fixture'); } },
  actions: { save(id) { calls.push('save:' + id); }, reload() {}, findPreview(id) { calls.push('preview-find:' + id); } },
  onView(view, id) { entries.set(id, { ...entries.get(id)!, viewState: view }); } });
const show = (id = 'first', mode: 'preview' | 'source' | 'split' = 'preview') => workspace.setDocument({ ...entries.get(id)!, viewState: { ...entries.get(id)!.viewState, mode } as ViewState });
const tool = (key: MessageKey) => {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button[data-label]')].find(b => b.dataset.label === uiText(key));
  if (!button || button.disabled) throw Error('TOOL_UNAVAILABLE:' + key);
  if (button.closest('[hidden]')) document.querySelector<HTMLButtonElement>('.rw-toolbar-end button[aria-haspopup="menu"]')!.click();
  button.focus(); button.click();
};
show();
const fixture = { workspace, buffers, calls, show, tool, clear: () => workspace.setDocument(null),
  state: () => ({ id: workspace.documentId, mounted: workspace.editor.mounted,
    text: workspace.documentId ? buffers.get(workspace.documentId).state.doc.toString() : '', feedback: document.querySelector('.rw-feedback')?.textContent }),
};
declare global { interface Window { sourceSearchLazy: typeof fixture } }
window.sourceSearchLazy = fixture;
