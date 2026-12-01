import { afterEach, expect, it, vi } from 'vitest';
import { AppController } from '../../../../../src/app/controller';
import { DocumentStore } from '../../../../../src/app/document-store';
import { CommandRouter } from '../../../../../src/app/command-router';
import { sessionContent } from '../../../../../src/session/snapshot';
import { deferred, register, registration, ticks } from '../../../../../tests/domain/helpers';
afterEach(() => vi.unstubAllGlobals());
const batch = (...ids: string[]) => ({ failures: [], successes: ids.map((id, inputIndex) => ({ inputIndex, document: { ...registration(id), registrationId: `new-${id}` } })) });
function harness() {
  const focus = { isConnected: true, focus: vi.fn(), closest: () => null };
  vi.stubGlobal('document', { activeElement: focus });
  const store = new DocumentStore(register(['C', 'B', 'A']));
  const shell = { focusDocument: vi.fn(), showError: vi.fn(), showNotice: vi.fn() };
  const client = { pickDocuments: vi.fn(), releaseDocument: vi.fn(async () => {}) };
  const app: any = Object.assign(Object.create(AppController.prototype), {
    store, initialized: true, closing: false, pickerPending: false, operations: Promise.resolve(), navigationIntent: 0,
    host: { capture: () => null }, shell, client, coordinator: { flush: async () => {} },
    commands: new CommandRouter({ open() {}, close() {}, pin() {} }),
  });
  return { app, store, client, shell, focus };
}
it('independent RV02-M1-001: stale picker failure reports once without restoring obsolete opener', async () => {
  const h = harness(), gate = deferred<any>(); h.client.pickDocuments.mockReturnValue(gate.promise);
  const opening = h.app.open(); await ticks(); h.app.navigateAdjacent('next');
  const generation = h.store.getSnapshot().generation;
  gate.reject(new Error('controlled native picker failure')); await opening;
  expect(h.store.getSnapshot().activeDocumentId).toBe('B'); expect(h.store.getSnapshot().generation).toBe(generation);
  expect(h.focus.focus).not.toHaveBeenCalled(); expect(h.shell.showError).toHaveBeenCalledTimes(1);
  expect(h.app.pickerPending).toBe(false);
});
it('independent RV02-M1-001: two stale batches join and renew owners without generating a new navigation', async () => {
  const h = harness(), flush = deferred<void>(); h.app.coordinator.flush = () => flush.promise;
  const close = h.app.close('C'); await ticks();
  const old = h.app.acceptBatch(batch('D'));
  const recent = h.app.acceptBatch({ failures: [], successes: [{ inputIndex: 0, document: { ...registration('D'), registrationId: 'newest-D' } }, { inputIndex: 1, document: { ...registration('E'), registrationId: 'newest-E' } }] });
  h.app.navigateAdjacent('next'); const generation = h.store.getSnapshot().generation;
  flush.resolve(); await Promise.all([close, old, recent]);
  expect(h.store.getSnapshot().activeDocumentId).toBe('B'); expect(h.store.getSnapshot().generation).toBe(generation);
  expect(h.store.getSnapshot().order.readingIds).toEqual(['E', 'D', 'A', 'B']);
  expect(h.store.getSnapshot().documents.find(entry => entry.id === 'D')?.registrationId).toBe('newest-D');
  expect(h.client.releaseDocument).toHaveBeenCalledExactlyOnceWith('C', undefined);
});
it('independent RV02-M1-001: pre-restore drop stays stale when navigation happens before pending drops drain', async () => {
  const h = harness(), restoring = deferred<void>(), sizing = deferred<void>();
  vi.stubGlobal('window', { innerWidth: 1180, innerHeight: 800 });
  let receive: (token: string) => void = () => {};
  Object.assign(h.client, {
    onDrop: async (handler: typeof receive) => { receive = handler; return () => {}; },
    onClose: async () => () => {}, onCommand: async () => () => {},
    restoreSession: async () => { await restoring.promise; return { snapshot: { ...sessionContent(h.store.getSnapshot()), revision: 1 },
      references: h.store.getSnapshot().documents.map(entry => registration(entry.id)) }; },
    setWindowSize: async () => sizing.promise, saveSession: async (s: any) => ({ committedRevision: s.revision }),
    claimDrop: vi.fn(async () => batch('D')),
  });
  Object.assign(h.shell, { render() {}, setInitialized() {}, resetReader() {} });
  Object.assign(h.app, { initialized: false, cleanups: [], pendingDrops: [], hostGeneration: -1,
    registry: { has: () => true }, host: { capture: () => null, activate: async () => {} } });
  const initialization = h.app.initialize(); await ticks(); receive('before-restore'); restoring.resolve(); await ticks();
  expect(h.app.initialized).toBe(true); expect((h.client as any).claimDrop).not.toHaveBeenCalled();
  h.app.navigateAdjacent('next'); expect(h.app.getSnapshot().activeDocumentId).toBe('B');
  sizing.resolve(); await initialization; await h.app.operations;
  expect(h.app.getSnapshot().activeDocumentId).toBe('B');
  expect(h.app.getSnapshot().documents.find((entry: any) => entry.id === 'D')?.registrationId).toBe('new-D');
  expect(h.shell.focusDocument).toHaveBeenLastCalledWith('B');
});
