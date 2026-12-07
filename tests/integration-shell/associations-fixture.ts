import '../../src/style.css';
import '../../src/settings/settings.css';
import { appI18n } from '../../src/i18n/app';
import { AssociationPanel } from '../../src/settings/association-panel';
import type { AssociationCatalog, AssociationHandler, AssociationRequest, AssociationRow, AssociationStatus } from '../../src/settings/association-client';

const handler = (handlerId: string, name: string, overrides: Partial<AssociationHandler> = {}): AssociationHandler => ({
  handlerId, name, location: null, quickFile: false, previous: false, current: false, ...overrides,
});
const editor = handler('editor', 'Fixture Editor', { current: true });
const quickFile = handler('quickfile', 'QuickFile', { quickFile: true });
const alternative = handler('alternate', 'Fixture Alternate');
const rows: AssociationRow[] = [{
  rowId: 'net.daringfireball.markdown', name: 'Markdown', extensions: ['md', 'markdown'], systemExtensions: ['md', 'markdown'],
  contentType: 'net.daringfireball.markdown', current: editor, restriction: null, filenames: [], rolesDiffer: false, pending: false, activity: null,
}, {
  rowId: 'public.html', name: 'HTML', extensions: ['htm', 'html'], systemExtensions: ['htm', 'html', 'shtml'],
  contentType: 'public.html', current: editor, restriction: null, filenames: [], rolesDiffer: true, pending: false, activity: null,
}, {
  rowId: 'public.plain-text', name: 'Plain text', extensions: ['text', 'txt'], systemExtensions: ['text', 'txt'],
  contentType: 'public.plain-text', current: editor, restriction: 'broadType', filenames: [], rolesDiffer: false, pending: false, activity: null,
}];
let revision = 1;
let notify: () => void = () => {};
const calls: AssociationRequest[] = [];
let releaseSet: (() => void) | undefined;
const findRow = (rowId: string): AssociationRow => rows.find(row => row.rowId === rowId)!;
const panel = new AssociationPanel(document.querySelector('main')!, appI18n, {
  list: async (): Promise<AssociationCatalog> => structuredClone({ catalogRevision: String(revision), rows }),
  handlers: async rowId => [editor, quickFile, alternative].map(app => ({ ...app, current: findRow(rowId).current?.handlerId === app.handlerId })),
  set: request => {
    calls.push(request);
    return new Promise(resolve => {
      releaseSet = () => resolve({ operationId: request.operationId, status: 'waiting' });
    });
  },
  subscribe: refresh => { notify = refresh; return Promise.resolve(() => { notify = () => {}; }); },
});

interface AssociationFixture {
  requests(): AssociationRequest[];
  release(): void;
  complete(status: AssociationStatus): void;
  external(): void;
}
declare global { interface Window { associationFixture: AssociationFixture } }
window.associationFixture = {
  requests: () => calls,
  release: () => releaseSet?.(),
  complete: status => {
    const last = calls.at(-1)!;
    const row = findRow(last.rowId);
    row.activity = { operationId: last.operationId, status };
    row.pending = status === 'waiting' || status === 'pending' || status === 'unconfirmed';
    if (status === 'confirmed' || status === 'observed') row.current = { ...quickFile, current: true };
    ++revision;
    notify();
  },
  external: () => {
    rows[0].current = alternative;
    rows[0].activity = null;
    rows[0].pending = false;
    ++revision;
    window.dispatchEvent(new Event('focus'));
  },
};
const visible = new AbortController();
panel.refresh({ reason: 'shown', signal: visible.signal });
window.addEventListener('focus', () => panel.refresh({ reason: 'window-focus', signal: visible.signal }));
