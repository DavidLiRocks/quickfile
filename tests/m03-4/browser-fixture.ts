import { DEFAULT_SETTINGS, type AppSettingsV1 } from '../../src/contracts/v03';
import { BufferStore } from '../../src/editor/buffers';
import { EditorHost } from '../../src/editor/host';
import { I18nService } from '../../src/i18n/service';
import { SettingsService } from '../../src/settings/service';
import { SettingsDialog } from '../../src/settings/dialog';
import { ThemeService } from '../../src/settings/theme';
import { EditorThemeBinding } from '../../src/settings/editor-theme';
import { readerError, ReaderFailure } from '../../src/domain/errors';

const root = document.querySelector<HTMLElement>('#app')!, opener = document.querySelector<HTMLButtonElement>('#open')!;
let disk: AppSettingsV1 = structuredClone(DEFAULT_SETTINGS), fail = false, writes = 0, before = 0, opened = 0, closed = 0;
const settings = new SettingsService({ read: async () => ({ value: disk, writable: true, diagnostics: [] }), write: async request => {
  writes++; if (fail) throw new ReaderFailure(readerError('SETTINGS_WRITE_FAILED', request.operationId, { scope: 'session' }));
  disk = { ...request.value, revision: disk.revision + 1 }; return disk;
} }, { value: disk, writable: true, diagnostics: [] });
const i18n = new I18nService({ languages: ['en'], root: document.documentElement });
const theme = new ThemeService('auto', matchMedia('(prefers-color-scheme: dark)'), document.documentElement);
const buffers = new BufferStore(); buffers.open({ documentId: 'draft', bytes: new TextEncoder().encode('original'), baseVersion: 'original-base', kind: 'text', writable: true });
const editor = new EditorHost(buffers, 'draft', document.querySelector<HTMLElement>('.editor')!);
const binding = new EditorThemeBinding(editor.view, () => buffers.isComposing('draft'));
binding.set(theme.snapshot().effective); theme.subscribe(state => binding.set(state.effective));
settings.subscribe(() => { theme.setPreference(settings.get().theme); i18n.setPreference(settings.get().locale); });
const dialog = new SettingsDialog({ parent: root, settings, i18n, beforeOpen: async () => { before++; await Promise.resolve(); },
  modalChanged: open => { if (open) opened++; else closed++; }, fallbackFocus: () => opener });
opener.addEventListener('click', () => { void dialog.open(); });
Object.assign(window, { m034: {
  settings, i18n, theme, dialog, editor, binding, buffers,
  failure: (value: boolean) => { fail = value; },
  counts: () => ({ writes, before, opened, closed }),
  edit: () => { editor.view.dispatch({ changes: { from: 8, insert: ' draft' }, selection: { anchor: 14 } }); },
  composition: (value: boolean) => { if (value) { buffers.beginComposition('draft'); i18n.setComposing(true); }
    else { buffers.endComposition('draft'); i18n.setComposing(false); binding.compositionEnded(); } },
  state: () => ({ text: editor.view.state.doc.toString(), revision: buffers.get('draft').revision,
    selection: editor.view.state.selection.main.anchor, dirty: buffers.get('draft').dirty, base: buffers.get('draft').baseVersion }),
} });
