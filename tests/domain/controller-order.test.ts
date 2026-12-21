import { it, expect, vi, afterEach } from 'vitest';
import { AppController } from '../../src/app/controller';
import { DocumentStore } from '../../src/app/document-store';
import { CommandRouter } from '../../src/app/command-router';
import { deferred, register, registration, ticks } from './helpers';
import type { RenderContext } from '../../src/renderers/contracts';
import type { RegisteredDocument } from '../../src/domain/document';
import type { NativeClient } from '../../src/native/client';
afterEach(() => vi.unstubAllGlobals());
function harness(ids = ['C', 'B', 'A'], firstFlush: Promise<void> = Promise.resolve()) {
  vi.stubGlobal('document', { activeElement: null }); let flushes = 0;
  const registered = new Map(ids.map(id => [id, 'owner-' + id]));
  const state = register(ids);
  const store = new DocumentStore({ ...state, documents: state.documents.map(doc => ({ ...doc, registrationId: 'owner-' + doc.id })) });
  const client = { releaseDocument: vi.fn(async (id: string, owner?: string) => { if (owner && registered.get(id) === owner) registered.delete(id); }) };
  const app: any = Object.assign(Object.create(AppController.prototype), {
    store, initialized: true, operations: Promise.resolve(), navigationIntent: 0,
    host: { capture: () => null }, shell: { focusDocument() {}, ensureDocumentVisible() {}, showError() {} }, client,
    coordinator: { flush: () => ++flushes === 1 ? firstFlush : Promise.resolve() },
    commands: new CommandRouter({ open() {}, close() {}, pin() {} }),
  });
  app.commands.configureLinks({ begin: () => { app.navigationIntent++; },
    resolve: (operation: () => Promise<RegisteredDocument>, current: () => boolean) => app.resolveLinkedDocument(operation, current) });
  const abort = new AbortController();
  const context: RenderContext = { documentId: 'A', generation: 1, signal: abort.signal, publish() {}, resources: { own() {}, async dispose() {} } };
  const links = (resolveDocumentLink: () => Promise<RegisteredDocument>) => app.commands.links({ ...client,
    issueLinkGesture: async () => crypto.randomUUID(), resolveDocumentLink } as unknown as NativeClient, context, () => !abort.signal.aborted);
  return { app: app as AppController, store, client, registered, abort, links };
}

it('a queued earlier switch cannot replace a newer accepted local document (M6-F01)', async () => {
  const gate = deferred<void>(), h = harness(undefined, gate.promise);
  const closing = h.app.close('B'); await ticks(); const earlier = h.app.activate('C');
  const newer = h.app.acceptBatch({ successes: [{ inputIndex: 0, document: registration('D') }], failures: [] });
  gate.resolve(); await Promise.all([closing, earlier, newer]);
  expect(h.app.getSnapshot().activeDocumentId).toBe('D');
  expect(h.app.getSnapshot().documents.map(document => document.id)).toEqual(['C', 'A', 'D']);
});

for (const existing of [false, true]) it(`late native resolution is reclaimed or adopted without changing the current reader (M6-F02, existing=${existing})`, async () => {
  const h = harness(existing ? ['D', 'B', 'A'] : undefined), gate = deferred<RegisteredDocument>();
  const links = h.links(() => gate.promise), gesture = await links.issueLinkGesture('read', 'link');
  const pending = links.resolveDocumentLink('read', 'link', gesture); await ticks();
  h.abort.abort(); h.registered.set('D', 'late-D'); gate.resolve({ ...registration('D'), registrationId: 'late-D' });
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(h.app.getSnapshot().activeDocumentId).toBe('A');
  if (existing) {
    expect(h.client.releaseDocument).not.toHaveBeenCalled();
    expect(h.app.getSnapshot().documents.find(doc => doc.id === 'D')?.registrationId).toBe('late-D');
  } else { expect(h.client.releaseDocument).toHaveBeenCalledExactlyOnceWith('D', 'late-D'); expect(h.registered.has('D')).toBe(false); }
});

it('a newer resolve/adoption waits until stale native release has completed (M6-F02 TOCTOU)', async () => {
  const h = harness(), nativeResult = deferred<RegisteredDocument>(), release = deferred<void>(); let calls = 0;
  h.client.releaseDocument.mockImplementationOnce(async id => { await release.promise; h.registered.delete(id); });
  const links = h.links(async () => { calls++; if (calls === 1) return nativeResult.promise;
    h.registered.set('D', 'new-D'); return { ...registration('D'), registrationId: 'new-D' }; });
  const oldGesture = await links.issueLinkGesture('read', 'D');
  const old = links.resolveDocumentLink('read', 'D', oldGesture); await ticks();
  h.app.commands.invalidateLinks(); h.registered.set('D', 'old-D'); nativeResult.resolve({ ...registration('D'), registrationId: 'old-D' }); await ticks();
  const oldRejected = expect(old).rejects.toMatchObject({ name: 'AbortError' });
  h.app.commands.beginLinkIntent(); const gesture = await links.issueLinkGesture('read', 'D'); const newer = links.resolveDocumentLink('read', 'D', gesture);
  await ticks(); expect(calls).toBe(1); expect(h.app.getSnapshot().documents.some(doc => doc.id === 'D')).toBe(false);
  release.resolve(); await oldRejected; await newer;
  expect(h.registered.get('D')).toBe('new-D'); expect(h.app.getSnapshot().activeDocumentId).toBe('D');
});

it('closing a background document cannot release the same document reopened by a newer link (M6-F03)', async () => {
  const flush = deferred<void>(), h = harness(undefined, flush.promise); let resolved = false;
  const closing = h.app.close('B'); await ticks();
  h.app.commands.beginLinkIntent();
  const links = h.links(async () => { resolved = true; h.registered.set('B', 'reopened-B'); return { ...registration('B'), registrationId: 'reopened-B' }; });
  const gesture = await links.issueLinkGesture('read', 'B'), reopening = links.resolveDocumentLink('read', 'B', gesture);
  await ticks(); expect(resolved).toBe(false);
  flush.resolve(); await Promise.all([closing, reopening]);
  expect(h.registered.get('B')).toBe('reopened-B'); expect(h.app.getSnapshot().activeDocumentId).toBe('B');
  expect(h.client.releaseDocument).toHaveBeenCalledExactlyOnceWith('B', 'owner-B');
});

it('an earlier close owns only its registration when a native drop already registered the same ID again', async () => {
  const flush = deferred<void>(), h = harness(undefined, flush.promise);
  const closing = h.app.close('B'); await ticks();
  h.registered.set('B', 'new-drop-B');
  const accepting = h.app.acceptBatch({ successes: [{ inputIndex: 0, document: { ...registration('B'), registrationId: 'new-drop-B' } }], failures: [] });
  flush.resolve(); await Promise.all([closing, accepting]);
  expect(h.registered.get('B')).toBe('new-drop-B'); expect(h.app.getSnapshot().activeDocumentId).toBe('B');
});

it('closing a restored missing entry requests placeholder cleanup rather than deleting a new registration', async () => {
  const h = harness(); const state = h.store.getSnapshot();
  (h.store as any).state = { ...state, documents: state.documents.map(doc => doc.id === 'B' ? { ...doc, fileRef: null, registrationId: undefined } : doc) };
  await h.app.close('B'); expect(h.client.releaseDocument).toHaveBeenCalledExactlyOnceWith('B', undefined);
  expect(h.registered.get('B')).toBe('owner-B');
});
