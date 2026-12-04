import '../../src/style.css';
import '../../src/app/product-reader.css';
import { AppShell } from '../../src/ui/shell';
import { ReadingWorkspace } from '../../src/ui/reading-workspace';
import { SettingsDialog } from '../../src/settings/dialog';
import { BufferStore } from '../../src/editor/buffers';
import { createDocumentState } from '../../src/app/document-store';
import { defaultViewState, immutableIds, type DocumentEntry } from '../../src/domain/document';
import { SettingsService } from '../../src/settings/service';
import { bindSettingsEnvironment, readySettingsEnvironment } from '../../src/settings/environment';
import { appI18n, messageRef } from '../../src/i18n/app';
import { catalogs } from '../../src/i18n/catalogs';
import { DEFAULT_SETTINGS } from '../../src/contracts/v03';
const before = Object.keys(catalogs);
const initial = { ...DEFAULT_SETTINGS, locale: 'de' as const };
const settings = new SettingsService({ read: async () => ({ value: initial, writable: true, diagnostics: [] }),
  write: async r => ({ ...r.value, revision: r.expectedRevision + 1 }) }, { value: initial, writable: true, diagnostics: [] });
bindSettingsEnvironment(settings, ['ja']);
const ready = await readySettingsEnvironment();
const root = document.querySelector<HTMLElement>('#app')!;
const entry: DocumentEntry = { id: 'draft', registrationId: 'r', fileRef: 'r', kind: 'markdown', language: null, displayName: '作者.md', displayPath: '/author/作者.md', group: 'reading',
  addedAt: 1, addedSequence: 1, groupJoinedAt: 1, pinOrder: null, pinnedAt: null, lastActivatedAt: 1, lastActivatedOrder: 1, status: 'ready', lastError: null, reloadError: null,
  viewState: { ...defaultViewState('markdown'), mode: 'source' } as DocumentEntry['viewState'], collapsedOutlineIds: immutableIds() };
const shell = new AppShell(root, { open() {}, activate() {}, adjacent() {}, move() {}, pin() {}, close() {}, reload() {}, reselect() {}, layout() {}, navigate() {}, collapse() {} });
shell.setInitialized(true); shell.render(createDocumentState([entry], entry.id));
const buffers = new BufferStore(); buffers.open({ documentId: entry.id, kind: 'markdown', bytes: new TextEncoder().encode('# 作者\n\nAuthor /路径.md\n'), writable: true, baseVersion: 'original' });
const workspace = new ReadingWorkspace(shell.rendererRoot, { buffers, settings, actions: { save() {}, reload() {} }, onView() {} }); workspace.setDocument(entry);
const dialog = new SettingsDialog({ parent: root, settings, i18n: appI18n, beforeOpen: async () => {}, modalChanged() {}, fallbackFocus: () => root });
const firstMount = { before, loaded: Object.keys(catalogs), ready, lang: document.documentElement.lang, dir: document.documentElement.dir, title: root.querySelector('.rw-workspace')?.getAttribute('aria-label') };
root.hidden = false;
Object.assign(window, { lazyMain: { firstMount, settings, i18n: appI18n, workspace, dialog, shell,
  state: () => ({ text: buffers.get(entry.id).state.doc.toString(), revision: buffers.get(entry.id).revision, dirty: buffers.get(entry.id).dirty, selection: buffers.get(entry.id).state.selection.main.toJSON() }),
  feedback: () => workspace.showFeedback(messageRef('editor.formatFailed', { detail: '/raw/作者.md {language}' })),
} });
