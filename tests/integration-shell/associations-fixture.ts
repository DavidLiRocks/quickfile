import '../../src/style.css';
import '../../src/settings/settings.css';
import '../../src/settings/theme.css';
import { appI18n } from '../../src/i18n/app';
import { AssociationPanel } from '../../src/settings/association-panel';
import { SettingsDialog } from '../../src/settings/dialog';
import { SettingsService } from '../../src/settings/service';
import { DEFAULT_SETTINGS } from '../../src/contracts/v03';
import type { AssociationCatalog, AssociationHandler, AssociationRequest, AssociationRow, AssociationStatus, HtmlFolderRules } from '../../src/settings/association-client';

const handler = (handlerId: string, name: string, overrides: Partial<AssociationHandler> = {}): AssociationHandler => ({
  handlerId, name, location: null, quickFile: false, previous: false, current: false, ...overrides,
});
const editor = handler('editor', 'Fixture Editor', { current: true });
const quickFile = handler('quickfile', 'QuickFile', { quickFile: true });
const alternative = handler('alternate', 'Fixture Alternate');
const params = new URLSearchParams(location.search);
const readOnly = params.has('readonly');
const standalone = params.has('standalone');
const rows: AssociationRow[] = [{
  rowId: 'com.adobe.pdf', name: 'PDF', extensions: ['pdf'], systemExtensions: ['pdf'],
  contentType: 'com.adobe.pdf', current: editor, restriction: null, filenames: [], rolesDiffer: false, pending: false, activity: null,
}, {
  rowId: 'public.html', name: 'HTML', extensions: ['htm', 'html'], systemExtensions: ['htm', 'html', 'shtml'],
  contentType: 'public.html', current: editor, restriction: 'htmlFolderRules', filenames: [], rolesDiffer: true, pending: false, activity: null,
}, {
  rowId: 'net.daringfireball.markdown', name: 'Markdown', extensions: ['md', 'markdown'], systemExtensions: ['md', 'markdown', 'mdown'],
  contentType: 'net.daringfireball.markdown', current: editor, restriction: null, filenames: [], rolesDiffer: false, pending: false, activity: null,
}, {
  rowId: 'public.plain-text', name: 'Plain text', extensions: ['text', 'txt'], systemExtensions: ['text', 'txt'],
  contentType: 'public.plain-text', current: editor, restriction: 'broadType', filenames: [], rolesDiffer: false, pending: false, activity: null,
}, {
  rowId: 'filenames', name: '', extensions: [], systemExtensions: [], contentType: null,
  current: null, restriction: 'filenameOnly', filenames: ['README', 'LICENSE'], rolesDiffer: false, pending: false, activity: null,
}, {
  rowId: 'public.yaml', name: 'YAML', extensions: ['yaml', 'yml'], systemExtensions: ['yaml', 'yml'],
  contentType: 'public.yaml', current: editor, restriction: null, filenames: [], rolesDiffer: false, pending: false, activity: null,
}, {
  rowId: 'public.json', name: 'JSON', extensions: ['json'], systemExtensions: ['json'],
  contentType: 'public.json', current: { ...quickFile, current: true }, restriction: null, filenames: [], rolesDiffer: false, pending: false, activity: null,
}];
let revision = 1;
let reads = 0;
let notify: () => void = () => {};
const calls: AssociationRequest[] = [];
let releaseSet: (() => void) | undefined;
let holdNextChoices = false;
let releaseChoices: (() => void) | undefined;
let htmlRules: HtmlFolderRules = { enabled: false, folders: [], service: 'enabled', processing: false, confirmed: 0, pendingRestore: 0, failures: 0, writable: true };
let htmlWrites = 0;
let htmlRetries = 0;
function updateHtmlRules(changes: Partial<HtmlFolderRules>): HtmlFolderRules {
  ++htmlWrites;
  return htmlRules = { ...htmlRules, ...changes };
}
if (readOnly) {
  for (const row of rows) {
    row.restriction ??= 'installedReleaseRequired';
    if (row.current?.quickFile) row.current = { ...row.current, quickFile: false, location: '/Applications/QuickFile.app' };
  }
  htmlRules = { ...htmlRules, enabled: !params.has('system'), folders: ['/example/Reports'], service: 'unavailable', confirmed: 13, writable: false };
}
const findRow = (rowId: string): AssociationRow => rows.find(row => row.rowId === rowId)!;
const createPanel = (host: HTMLElement) => new AssociationPanel(host, appI18n, {
  list: async (): Promise<AssociationCatalog> => {
    ++reads;
    return structuredClone({ catalogRevision: String(revision), rows });
  },
  handlers: async rowId => {
    if (holdNextChoices) {
      holdNextChoices = false;
      await new Promise<void>(resolve => { releaseChoices = resolve; });
    }
    const apps = rowId === 'public.yaml' || rowId === 'public.json' ? [editor, alternative] : [editor, quickFile, alternative];
    return apps.map(app => ({ ...app, current: findRow(rowId).current?.handlerId === app.handlerId }));
  },
  set: request => {
    calls.push(request);
    return new Promise(resolve => {
      releaseSet = () => resolve({ operationId: request.operationId, status: 'waiting' });
    });
  },
  readHtmlFolders: async () => htmlRules,
  retryHtmlFolderAgent: async () => {
    ++htmlRetries;
    return htmlRules = { ...htmlRules, service: 'enabled', processing: true };
  },
  setHtmlFolderMode: async enabled => updateHtmlRules({ enabled }),
  addHtmlFolder: async () => updateHtmlRules({ folders: [...htmlRules.folders, '/example/Reports'], processing: true, confirmed: 2 }),
  removeHtmlFolder: async folder => updateHtmlRules({ folders: htmlRules.folders.filter(path => path !== folder) }),
  openHtmlBackgroundSettings: async () => {},
  subscribe: refresh => { notify = refresh; return Promise.resolve(() => { notify = () => {}; }); },
});

interface AssociationFixture {
  requests(): AssociationRequest[];
  htmlWrites(): number;
  htmlRetries(): number;
  reportHtml(changes: Partial<HtmlFolderRules>): void;
  reads(): number;
  release(): void;
  holdChoices(): void;
  releaseChoices(): void;
  complete(status: AssociationStatus): void;
  external(): void;
}
declare global { interface Window { associationFixture: AssociationFixture } }
window.associationFixture = {
  requests: () => calls,
  htmlWrites: () => htmlWrites,
  htmlRetries: () => htmlRetries,
  reportHtml: changes => { htmlRules = { ...htmlRules, ...changes }; },
  reads: () => reads,
  release: () => releaseSet?.(),
  holdChoices: () => { holdNextChoices = true; },
  releaseChoices: () => releaseChoices?.(),
  complete: status => {
    const last = calls.at(-1)!;
    const row = findRow(last.rowId);
    row.activity = { operationId: last.operationId, status };
    row.pending = status === 'waiting' || status === 'pending' || status === 'unconfirmed' || status === 'observed';
    if (status === 'confirmed' || status === 'observed') row.current = { ...quickFile, current: true };
    ++revision;
    notify();
  },
  external: () => {
    const markdown = findRow('net.daringfireball.markdown');
    markdown.current = alternative;
    markdown.activity = null;
    markdown.pending = false;
    ++revision;
    window.dispatchEvent(new Event('focus'));
  },
};
const root = document.querySelector('main')!;
if (standalone) root.id = 'app';
const opener = document.createElement('button');
opener.textContent = 'Open Settings';
if (!standalone) root.append(opener);
const initialSettings = { value: DEFAULT_SETTINGS, writable: true, diagnostics: [] };
const settings = new SettingsService({
  read: async () => initialSettings,
  write: async request => ({ ...request.value, revision: request.expectedRevision + 1 }),
}, initialSettings);
const dialog = new SettingsDialog({
  parent: root, settings, i18n: appI18n, createFileAssociationsPanel: createPanel,
  requestWindowClose: standalone ? () => dialog.close() : undefined,
  beforeOpen: async () => {}, modalChanged() {}, fallbackFocus: () => opener,
});
if (standalone) {
  void appI18n.configure('auto', navigator.languages).then(() => dialog.open('file-associations'));
} else {
  opener.addEventListener('click', () => void dialog.open());
}
