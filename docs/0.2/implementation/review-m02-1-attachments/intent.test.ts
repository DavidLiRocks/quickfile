import { afterEach, expect, it, vi } from 'vitest';
import { AppController } from '../../../../src/app/controller';
import { DocumentStore } from '../../../../src/app/document-store';
import { CommandRouter } from '../../../../src/app/command-router';
import { deferred, register, registration, ticks } from '../../../../tests/domain/helpers';
afterEach(() => vi.unstubAllGlobals());
function harness() {
  const focus = { isConnected: true, focus: vi.fn(), closest: () => null };
  vi.stubGlobal('document', { activeElement: focus });
  const store = new DocumentStore(register(['C', 'B', 'A']));
  const app: any = Object.assign(Object.create(AppController.prototype), {
    store, initialized: true, closing: false, pickerPending: false,
    operations: Promise.resolve(), navigationIntent: 0,
    host: { capture: () => null }, shell: { focusDocument() {}, showError() {}, showNotice() {} },
    client: { releaseDocument: vi.fn(async () => {}) },
    coordinator: { flush: async () => {} },
    commands: new CommandRouter({ open() {}, close() {}, pin() {} }),
  });
  return { app, store, focus };
}
it('RV02-M1-001: a pending picker result cannot reverse a newer adjacent selection', async () => {
  const h = harness(), picker = deferred<any>();
  h.app.client.pickDocuments = () => picker.promise;
  const opening = h.app.open(); await ticks();
  h.app.navigateAdjacent('next');
  expect(h.store.getSnapshot().activeDocumentId).toBe('B');
  picker.resolve({ successes: [{ inputIndex: 0, document: registration('D') }], failures: [] });
  await opening;
  console.log('pending picker final active:', h.store.getSnapshot().activeDocumentId,
    'old focus restored:', h.focus.focus.mock.calls.length);
  expect(h.store.getSnapshot().activeDocumentId).toBe('B');
});
it('RV02-M1-001: a queued accepted batch cannot reverse a newer adjacent selection', async () => {
  const h = harness(), writer = deferred<void>();
  h.app.coordinator.flush = () => writer.promise;
  const closing = h.app.close('C'); await ticks();
  expect(h.store.getSnapshot().documents.some(entry => entry.id === 'C')).toBe(false);
  const opening = h.app.acceptBatch({ successes: [{ inputIndex: 0, document: registration('D') }], failures: [] });
  h.app.navigateAdjacent('next');
  expect(h.store.getSnapshot().activeDocumentId).toBe('B');
  writer.resolve(); await Promise.all([closing, opening]);
  console.log('queued batch final active:', h.store.getSnapshot().activeDocumentId);
  expect(h.store.getSnapshot().activeDocumentId).toBe('B');
});
