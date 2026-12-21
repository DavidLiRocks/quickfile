import { afterEach, expect, it, vi } from 'vitest';
import { AppController } from '../../src/app/controller';
import { CommandRouter } from '../../src/app/command-router';
import { DocumentStore } from '../../src/app/document-store';
import type { DocumentEntry, RegistrationBatch } from '../../src/domain/document';
import { sessionContent } from '../../src/session/snapshot';
import { deferred, register, registration, ticks } from '../domain/helpers';

afterEach(() => vi.unstubAllGlobals());
const batch = (...ids: string[]): RegistrationBatch => ({ successes: ids.map((id, inputIndex) => ({ inputIndex, document: { ...registration(id), registrationId: `new-${id}` } })), failures: [] });
function harness(ids = ['A', 'B', 'C']) {
  const focus = { isConnected: true, focus: vi.fn(), closest: () => null };
  vi.stubGlobal('document', { activeElement: focus });
  const initial = register(['A'], register(ids));
  const store = new DocumentStore({ ...initial, documents: initial.documents.map(entry => ({ ...entry, registrationId: `old-${entry.id}` })) });
  const owners = new Map(ids.map(id => [id, `old-${id}`]));
  const client = {
    pickDocuments: vi.fn(async (): Promise<RegistrationBatch> => batch()),
    releaseDocument: vi.fn(async (id: string, owner?: string) => { if (owners.get(id) === owner) owners.delete(id); }),
  };
  const shell = { stopReveal: vi.fn(), searchMembershipChanged: vi.fn(), ensureDocumentVisible: vi.fn(), focusDocument: vi.fn(), showError: vi.fn(), showNotice: vi.fn(), setOpenPending: vi.fn() };
  const coordinator = { flush: vi.fn(async () => {}) };
  const app = Object.assign(Object.create(AppController.prototype), {
    store, options: {}, initialized: true, closing: false, pickerPending: false, operations: Promise.resolve(), navigationIntent: 0,
    host: { capture: () => null }, shell, client, coordinator,
    commands: new CommandRouter({ open() {}, close() {}, pin() {} }),
  }) as AppController;
  return { app, store, focus, shell, client, coordinator, owners };
}

it('RV02-M1-001: pending picker adopts new registrations without replacing newer arrow selection or focus', async () => {
  const h = harness(), picker = deferred<RegistrationBatch>(); h.client.pickDocuments.mockReturnValueOnce(picker.promise);
  const opening = h.app.open(); await ticks(); h.app.navigateAdjacent('next');
  expect(h.app.getSnapshot().activeDocumentId).toBe('B'); h.owners.set('D', 'new-D'); picker.resolve(batch('D')); await opening;
  expect(h.app.getSnapshot().activeDocumentId).toBe('B'); expect(h.shell.ensureDocumentVisible).toHaveBeenLastCalledWith('B'); expect(h.shell.focusDocument).not.toHaveBeenCalled(); expect(h.focus.focus).not.toHaveBeenCalled(); expect(document.activeElement).toBe(h.focus);
  expect(h.shell.ensureDocumentVisible.mock.calls).toEqual([['B']]);
  expect(h.app.getSnapshot().documents.find(entry => entry.id === 'D')?.registrationId).toBe('new-D'); expect(h.client.releaseDocument).not.toHaveBeenCalled();
});

it('RV02-M1-001: batch waiting behind close/flush preserves newer selection and adopts both new and renewed owners', async () => {
  const h = harness(), writer = deferred<void>(); h.coordinator.flush.mockReturnValueOnce(writer.promise);
  const closing = h.app.close('C'); await ticks(); expect(h.app.getSnapshot().documents.some(entry => entry.id === 'C')).toBe(false);
  h.owners.set('B', 'new-B'); h.owners.set('D', 'new-D'); const opening = h.app.acceptBatch(batch('B', 'D')); h.app.navigateAdjacent('next');
  expect(h.app.getSnapshot().activeDocumentId).toBe('B'); writer.resolve(); await Promise.all([closing, opening]);
  expect(h.app.getSnapshot().activeDocumentId).toBe('B'); expect(h.shell.ensureDocumentVisible).toHaveBeenLastCalledWith('B'); expect(h.shell.focusDocument).not.toHaveBeenCalled();
  expect(h.app.getSnapshot().order.readingIds).toEqual(['A', 'B', 'D']);
  expect(h.app.getSnapshot().documents.find(entry => entry.id === 'B')?.registrationId).toBe('new-B');
  expect(h.app.getSnapshot().documents.find(entry => entry.id === 'D')?.registrationId).toBe('new-D');
  expect(h.client.releaseDocument).toHaveBeenCalledExactlyOnceWith('C', 'old-C'); expect(h.owners.get('B')).toBe('new-B'); expect(h.owners.get('D')).toBe('new-D');
});

it('a superseded queued picker is skipped before displaying a native dialog', async () => {
  const h = harness(), writer = deferred<void>(); h.coordinator.flush.mockReturnValueOnce(writer.promise);
  const closing = h.app.close('C'); await ticks(); const opening = h.app.open(); h.app.navigateAdjacent('next'); writer.resolve(); await Promise.all([closing, opening]);
  expect(h.client.pickDocuments).not.toHaveBeenCalled(); expect(h.app.getSnapshot().activeDocumentId).toBe('B'); expect(h.focus.focus).not.toHaveBeenCalled();
  expect(h.shell.setOpenPending.mock.calls).toEqual([[true], [false]]);
});

it('the open controls stay disabled for a pending picker and recover when the picker fails', async () => {
  const h = harness(), picker = deferred<RegistrationBatch>();
  h.client.pickDocuments.mockReturnValueOnce(picker.promise);
  const opening = h.app.open();
  expect(h.app.open()).toBe(opening);
  await ticks();
  expect(h.client.pickDocuments).toHaveBeenCalledOnce();
  expect(h.shell.setOpenPending.mock.calls).toEqual([[true]]);

  picker.reject(new Error('picker unavailable'));
  await opening;
  expect(h.shell.setOpenPending.mock.calls).toEqual([[true], [false]]);
  expect(h.shell.showError).toHaveBeenCalledOnce();
  expect(h.focus.focus).toHaveBeenCalledOnce();
  await h.app.open();
  expect(h.client.pickDocuments).toHaveBeenCalledTimes(2);
});

it('the current picker activates only its final success without revealing a pending read', async () => {
  const h = harness(); h.client.pickDocuments.mockResolvedValueOnce(batch('D', 'E')); await h.app.open();
  expect(h.app.getSnapshot().activeDocumentId).toBe('E'); expect(h.shell.focusDocument).not.toHaveBeenCalled(); expect(h.shell.ensureDocumentVisible).not.toHaveBeenCalled(); expect(h.focus.focus).not.toHaveBeenCalled();
});

it.each([false, true])('picker cancellation restores its opener only if the intent is current (superseded=%s)', async superseded => {
  const h = harness(), picker = deferred<RegistrationBatch>(); h.client.pickDocuments.mockReturnValueOnce(picker.promise);
  const opening = h.app.open(); await ticks(); if (superseded) h.app.navigateAdjacent('next'); picker.resolve(batch()); await opening;
  expect(h.focus.focus).toHaveBeenCalledTimes(superseded ? 0 : 1); expect(h.app.getSnapshot().activeDocumentId).toBe(superseded ? 'B' : 'A');
});

it('clicking the current row reasserts its navigation intent while an older picker is pending', async () => {
  const h = harness(), picker = deferred<RegistrationBatch>(); h.client.pickDocuments.mockReturnValueOnce(picker.promise);
  const opening = h.app.open(); await ticks(); await h.app.activate('A'); picker.resolve(batch('D')); await opening;
  expect(h.app.getSnapshot().activeDocumentId).toBe('A'); expect(h.focus.focus).not.toHaveBeenCalled(); expect(h.shell.focusDocument).not.toHaveBeenCalled();
});

it('a stale batch reaching an empty reader selects a valid fallback without reclaiming focus', async () => {
  const h = harness(['A']), writer = deferred<void>(); h.coordinator.flush.mockReturnValueOnce(writer.promise);
  const closing = h.app.close('A'); await ticks(); const opening = h.app.acceptBatch(batch('D')); h.app.navigateAdjacent('next');
  const calls = h.shell.focusDocument.mock.calls.length; writer.resolve(); await Promise.all([closing, opening]);
  expect(h.app.getSnapshot().activeDocumentId).toBe('D'); expect(h.shell.focusDocument).toHaveBeenCalledTimes(calls);
  expect(sessionContent(h.app.getSnapshot())).toMatchObject({ activeDocumentId: 'D', order: { readingIds: ['D'] } });
});

it.each([false, true])('a native drop keeps its receipt intent through a stale claim (beforeRestore=%s)', async beforeRestore => {
  const h = harness(); vi.stubGlobal('window', { innerWidth: 1180, innerHeight: 800 });
  let receive: (token: string) => void = () => {};
  const claimed = deferred<RegistrationBatch>(), restoring = deferred<void>();
  const client = Object.assign(h.client, {
    onDrop: async (handler: typeof receive) => { receive = handler; return () => {}; }, onClose: async () => () => {}, onCommand: async () => () => {},
    restoreSession: async () => { if (beforeRestore) await restoring.promise; return { snapshot: { ...sessionContent(h.store.getSnapshot()), revision: 1 }, references: h.store.getSnapshot().documents.map(entry => registration(entry.id)) }; },
    setWindowSize: async () => {}, saveSession: async (snapshot: { revision: number }) => ({ committedRevision: snapshot.revision }), claimDrop: vi.fn(() => claimed.promise),
  });
  Object.assign(h.shell, { render() {}, setInitialized() {}, resetReader() {} });
  Object.assign(h.app, { client, initialized: false, cleanups: [], pendingDrops: [], hostGeneration: -1, registry: { has: () => true }, host: { capture: () => null, activate: async () => {} } });
  const initialization = h.app.initialize(); await ticks();
  if (beforeRestore) { receive('drop-1'); restoring.resolve(); }
  await initialization; if (!beforeRestore) receive('drop-1'); await ticks(); expect(client.claimDrop).toHaveBeenCalledWith('drop-1');
  h.app.navigateAdjacent('next'); claimed.resolve(batch('D')); await ticks();
  expect(h.app.getSnapshot().activeDocumentId).toBe('B'); expect(h.shell.ensureDocumentVisible).toHaveBeenLastCalledWith('B'); expect(h.shell.focusDocument).not.toHaveBeenCalled(); expect(h.app.getSnapshot().documents.find(entry => entry.id === 'D')?.registrationId).toBe('new-D');
});

it.each(['cancelled', 'transport failure'] as const)('settles restored rows after %s before the first registration', async outcome => {
  const h = harness(['B', 'A']);
  vi.stubGlobal('window', { innerWidth: 1180, innerHeight: 800 });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: vi.fn() });
  const progress = { batchId: crypto.randomUUID(), origin: 'session', status: 'active', totalInputs: 2,
    acceptedCount: 0, failedCount: 0, nextSegmentIndex: 0, sequence: 0, timing: { clockId: 'test', startedNs: '1' } };
  const state = h.store.getSnapshot();
  const saved = sessionContent(state);
  const listen = async () => () => {};
  const saveSession = vi.fn(async ({ revision }: { revision: number }) => ({ committedRevision: revision }));
  Object.assign(h.client, { onDrop: listen, onClose: listen, onCommand: listen, saveSession,
    restoreSession: async () => ({
      snapshot: { ...saved, documents: saved.documents.map(doc => ({ ...doc, fileRef: null })), revision: 17 },
      references: state.documents.map(({ id, displayName, displayPath }) => ({ id, displayName, displayPath, fileRef: null, pending: true })),
      bulk: { progress, documentIds: ['A', 'B'] },
    }) });
  const retire = vi.fn(async (request: { committedRevision: number }) => {
    if (request.committedRevision === 17) throw Error('BULK_SESSION_UNCOMMITTED');
    return { ...request, retired: true };
  });
  const client = { getState: async () => {
    if (outcome === 'transport failure') throw Error('offline');
    return { ...progress, status: 'cancelled', sequence: 1 };
  } };
  Object.assign(h.shell, { render() {}, setInitialized() {}, resetReader() {} });
  Object.assign(h.app, {
    initialized: false, cleanups: [], pendingDrops: [], hostGeneration: -1, registry: { has: () => true },
    options: { bulk: { client, retire } }, bulkTasks: new Map(), bulkSeen: new Set(), bulkCheckpoints: new Map(),
    bulkFailures: new Map(), restoreBulkDocuments: new Map(), registrationWaiting: null,
    host: { capture: () => null, clear: async () => {}, activate: async (entry: DocumentEntry, generation: number) => {
      (h.app as unknown as { store: DocumentStore }).store.dispatch({ type: 'LOAD_FAILED', documentId: entry.id, generation,
        error: entry.lastError! });
    } },
  });
  await h.app.initialize();
  expect(h.app.getSnapshot().pending).toBeNull();
  expect(h.app.getSnapshot().documents.every(row => !row.registrationPending && row.lastError && !row.fileRef)).toBe(true);
  if (outcome === 'cancelled') {
    expect(saveSession).toHaveBeenCalledWith(expect.objectContaining({ revision: 18, order: saved.order }));
    expect(retire).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ committedRevision: 18, publishedThrough: -1 }));
  }
  await h.app.activate('B');
  expect(h.app.getSnapshot()).toMatchObject({ activeDocumentId: 'B', pending: null });
  const reselect = vi.spyOn(h.app, 'reselect').mockResolvedValue();
  await h.app.reload();
  expect(reselect).toHaveBeenCalledWith(true);
});
