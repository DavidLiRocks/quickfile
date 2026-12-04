import '../../../src/style.css';
import { AppController } from '../../../src/app/controller';
import { TextSession } from '../../../src/app/text-session';
import { nativeClient } from '../../../src/native/client';
import { desktopClient } from '../../../src/native/desktop-client';
import { createTextNativeClient } from '../../../src/native/text-client';
import { nativeDocumentSource } from '../../../src/app/native-document-source';
import { RendererRegistry } from '../../../src/app/renderer-registry';
import { registerProductRenderers } from '../../../src/app/product-renderers';
import type { DocumentEntry } from '../../../src/domain/document';
import { ReaderFailure } from '../../../src/domain/errors';

const result: { stage: string; checks: string[]; restored?: boolean; coldOwners?: unknown; error?: string } = { stage: 'boot', checks: [] };
async function until<T>(read: () => T | Promise<T>): Promise<NonNullable<T>> {
  const start = Date.now();
  while (Date.now() - start < 25000) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error('Timed out waiting for product state');
}
const check = (condition: unknown, label: string) => { if (!condition) throw new Error(label); result.checks.push(label); };
let warmEvents = 0, observingWarm = false;
const desktop = { ...desktopClient, async onOpenAvailable(handler: () => void, onError?: Parameters<typeof desktopClient.onOpenAvailable>[1]) {
  return desktopClient.onOpenAvailable(() => { if (observingWarm) warmEvents++; handler(); }, onError);
} };
const client = { ...nativeClient, async restoreSession() {
  // Hold only this test frontend's call until real cold registration is present.
  // This deterministically reproduces Finder-before-session-recovery, with no
  // altered commands, fabricated owners or relaxed native registration checks.
  const pending = await until(async () => {
    const queued = await desktopClient.listPendingOpenEvents();
    return queued.events.flatMap(event => event.batch.successes).length >= 5 ? queued : undefined;
  });
  const latest = new Map(pending.events.flatMap(event => event.batch.successes).map(success => [success.document.id, success.document]));
  const restored = await nativeClient.restoreSession();
  result.restored = restored.snapshot.documents.length > 0;
  result.coldOwners = restored.references.map(reference => ({ id: reference.id, matchesQueued: reference.registrationId === latest.get(reference.id)?.registrationId }));
  for (const reference of restored.references) {
    const queued = latest.get(reference.id); if (queued) check(reference.registrationId === queued.registrationId, 'recovery preserved queued owner: ' + queued.displayName);
  }
  return restored;
} };
const registry = new RendererRegistry(), textClient = createTextNativeClient();
const source = nativeDocumentSource(client, error => app.shell.showError(error));
const app = new AppController(document.querySelector('#app')!, client, registry, source, { editing: { textClient, desktop } });
registerProductRenderers(registry, client, source, app.commands, context => app.isRendererInteractive(context.documentId, context.generation), { showPdfControls: false });
const reporter = new TextSession({ client: textClient, entryFor: id => app.getSnapshot().documents.find(entry => entry.id === id) });
const entry = (name: string) => app.getSnapshot().documents.find(entry => entry.displayName === name);
async function report(stage: string): Promise<void> {
  result.stage = stage; const document = entry('cold-open-report.json'); if (!document) throw new Error('Missing report registration');
  await reporter.ensure(document, app.getSnapshot().generation); const buffer = reporter.buffers.get(document.id);
  const applied = reporter.buffers.apply(document.id, { changes: { from: 0, to: buffer.state.doc.length, insert: JSON.stringify(result, null, 2) } });
  if (!applied.accepted || (await reporter.save(document.id)).status !== 'committed') throw new Error('Report save failed');
}
async function ready(document: DocumentEntry): Promise<void> {
  await until(() => !app.getSnapshot().pending && app.isInteractive(document.id, app.getSnapshot().generation));
  check(app.editing!.session.buffers.has(document.id), 'real text snapshot ready: ' + document.displayName);
  check(!app.editing!.diagnostics.list(document.id).some(issue => issue.code === 'REGISTRATION_EXPIRED'), 'no expired registration: ' + document.displayName);
}
async function run() {
  await app.initialize(); await report('initialized');
  await until(async () => !(await desktopClient.listPendingOpenEvents()).events.length);
  await report('queue-accepted');
  check(!!entry('cold-open-report.json'), 'real cold queue accepted and acknowledged');
  const markdownName = entry('README.md') ? 'README.md' : 'source.md';
  for (const name of ['source.html', markdownName, 'source.txt', 'source.json']) {
    const document = entry(name)!; check(!!document, 'registered ' + name); await app.activate(document.id); await report('activating-' + name); await ready(document);
    await report('ready-' + name);
    if (name === 'source.html') check(!!document && !!window.document.querySelector('iframe.html-reader'), 'HTML preview mounted through actual renderer');
  }
  if (markdownName === 'README.md') {
    await report('preparing-parent-link');
    const source = entry(markdownName)!;
    const scope = await textClient.openResources({ documentId: source.id, registrationId: source.registrationId! }, app.getSnapshot().generation);
    try {
      const reference = '../../0.2/implementation/execution.md';
      const link = await nativeClient.registerLink(scope.resourceScopeToken, reference);
      const gesture = await nativeClient.issueLinkGesture(scope.resourceScopeToken, link.linkId);
      const target = await nativeClient.resolveDocumentLink(scope.resourceScopeToken, link.linkId, gesture);
      check(target.displayName === 'execution.md' && target.displayPath.endsWith('/docs/0.2/implementation/execution.md'), 'actual README parent-relative link resolves the supported target');
      await app.acceptBatch({ successes: [{ inputIndex: 0, document: target }], failures: [] }); await ready(entry('execution.md')!);
      check(app.editing!.session.buffers.get(target.id).state.doc.toString().includes('实施'), 'parent-relative target has a real text snapshot');
      let blocked = false;
      try { await nativeClient.resolveResource(scope.resourceScopeToken, reference); } catch (cause) { blocked = cause instanceof ReaderFailure && cause.error.code === 'RESOURCE_OUTSIDE_ROOT'; }
      check(blocked, 'passive resource reads remain bounded to the source directory');
      let replayed = false;
      try { await nativeClient.resolveDocumentLink(scope.resourceScopeToken, link.linkId, gesture); } catch (cause) { replayed = cause instanceof ReaderFailure && cause.error.code === 'GESTURE_REQUIRED'; }
      check(replayed, 'parent-relative document gesture is single use');
    } finally { await textClient.closeResources(scope.resourceScopeToken); }
  }
  const reveal = entry(markdownName)!;
  await nativeClient.revealDocument(reveal.id, reveal.registrationId!);
  check(true, 'default native Finder reveal accepted the registered Markdown path');
  observingWarm = true; await report('warm-ready');
  await until(() => warmEvents > 0); await until(async () => !(await desktopClient.listPendingOpenEvents()).events.length);
  const html = entry('source.html')!; await until(() => app.getSnapshot().activeDocumentId === html.id); await ready(html);
  check(warmEvents > 0, 'warm LaunchServices delivery succeeded');
  await app.flush(); await reporter.flushOwnership(); await report('passed');
}
void run().catch(async cause => { result.error = String(cause); await report('failed').catch(() => {}); });
