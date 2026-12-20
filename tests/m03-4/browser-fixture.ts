import { DEFAULT_SETTINGS, type AppSettingsV1 } from '../../src/contracts/v03';
import { BufferStore } from '../../src/editor/buffers';
import { EditorHost } from '../../src/editor/host';
import { I18nService } from '../../src/i18n/service';
import { SettingsService } from '../../src/settings/service';
import { SettingsDialog } from '../../src/settings/dialog';
import { ThemeService } from '../../src/settings/theme';
import { EditorThemeBinding } from '../../src/settings/editor-theme';
import { readerError, ReaderFailure } from '../../src/domain/errors';
import { UpdatePreferences, type UpdatePreferencesV1 } from '../../src/settings/update-preferences';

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
let updateDisk: UpdatePreferencesV1 = { schemaVersion: 1, revision: 0, autoUpdate: true, connectionMode: 'system' };
let failUpdate = false, associationDisposals = 0;
let releaseWrite: (() => void) | undefined;
let heldWrite: Promise<void> | undefined;
const associationReads: { reason: string; signal: AbortSignal }[] = [];
let nextOpen: Promise<void> | undefined;
const updatePreferences = new UpdatePreferences({
  read: async () => updateDisk,
  async write(request) {
    await heldWrite;
    if (failUpdate) throw new ReaderFailure(readerError('SETTINGS_WRITE_FAILED', request.operationId, { scope: 'session' }));
    updateDisk = { ...updateDisk, revision: updateDisk.revision + 1, autoUpdate: request.autoUpdate, connectionMode: request.connectionMode };
    return updateDisk;
  },
});
const dialog = new SettingsDialog({ parent: root, settings, i18n, beforeOpen: async () => {
  before++;
  const waiting = nextOpen; nextOpen = undefined;
  await waiting;
},
  updatePreferences,
  createFileAssociationsPanel(host) {
    const app = document.createElement('button');
    app.type = 'button'; app.textContent = 'Fixture PDF handler';
    const link = document.createElement('a');
    link.href = '#fixture-help'; link.textContent = 'Fixture help';
    host.append(app, link);
    return {
      refresh: read => { associationReads.push(read); },
      dispose: () => { associationDisposals++; },
    };
  },
  modalChanged: open => { if (open) opened++; else closed++; }, fallbackFocus: () => opener });
opener.addEventListener('click', () => { void dialog.open(); });
Object.assign(window, { m034: {
  settings, i18n, theme, dialog, editor, binding, buffers,
  update: {
    fail: (value: boolean) => { failUpdate = value; },
    external: (autoUpdate: boolean, connectionMode = updateDisk.connectionMode) => { updateDisk = { ...updateDisk, revision: updateDisk.revision + 1, autoUpdate, connectionMode }; },
    hold: () => { heldWrite = new Promise(resolve => { releaseWrite = resolve; }); },
    release: () => { releaseWrite?.(); heldWrite = undefined; },
  },
  delayNextOpen: () => {
    let release!: () => void;
    nextOpen = new Promise(resolve => { release = resolve; });
    return release;
  },
  associations: () => ({ disposals: associationDisposals, reads: associationReads.map(read => ({ reason: read.reason, aborted: read.signal.aborted })) }),
  failure: (value: boolean) => { fail = value; },
  counts: () => ({ writes, before, opened, closed }),
  edit: () => { editor.view.dispatch({ changes: { from: 8, insert: ' draft' }, selection: { anchor: 14 } }); },
  composition: (value: boolean) => { if (value) { buffers.beginComposition('draft'); i18n.setComposing(true); }
    else { buffers.endComposition('draft'); i18n.setComposing(false); binding.compositionEnded(); } },
  state: () => ({ text: editor.view.state.doc.toString(), revision: buffers.get('draft').revision,
    selection: editor.view.state.selection.main.anchor, dirty: buffers.get('draft').dirty, base: buffers.get('draft').baseVersion }),
} });
