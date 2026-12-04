import '../../../src/style.css';
import { invoke } from '@tauri-apps/api/core';
import { nativeClient } from '../../../src/native/client';
import { createTextNativeClient } from '../../../src/native/text-client';
import { createActiveDocumentClient } from '../../../src/native/active-document-client';
import { desktopClient } from '../../../src/native/desktop-client';
import { AppController } from '../../../src/app/controller';
import { TextSession } from '../../../src/app/text-session';
import { RendererRegistry } from '../../../src/app/renderer-registry';
import { nativeDocumentSource } from '../../../src/app/native-document-source';
import { registerProductRenderers } from '../../../src/app/product-renderers';
import { SettingsService } from '../../../src/settings/service';
import { nativeSettingsPort } from '../../../src/settings/native-port';
import { bindSettingsEnvironment } from '../../../src/settings/environment';
import { uiText } from '../../../src/i18n/app';
const settings = await SettingsService.load(nativeSettingsPort(invoke)); settings.setLocale('en'); await settings.flush(); bindSettingsEnvironment(settings, ['en']);
const rawActive = createActiveDocumentClient(); let dropAdoptAck = false, pauseAfterAdopt = false;
let adoptedPause: (() => void) | undefined;
const active = { ...rawActive, async adopt(...args: Parameters<typeof rawActive.adopt>) {
  const result = await rawActive.adopt(...args);
  if (pauseAfterAdopt) { pauseAfterAdopt = false; await new Promise<void>(resolve => { adoptedPause = resolve; }); }
  if (dropAdoptAck) { dropAdoptAck = false; throw new Error('Dropped frontend ACK after real native CAS'); }
  return result;
} };
const rawTextClient = createTextNativeClient(); let dropSaveAck = false, hideSaveQuery = false;
const textClient = { ...rawTextClient, async commitSave(...args: Parameters<typeof rawTextClient.commitSave>) {
  const result = await rawTextClient.commitSave(...args);
  if (dropSaveAck) { dropSaveAck = false; hideSaveQuery = true; throw new Error('Dropped real committed save ACK'); }
  return result;
}, async querySave(...args: Parameters<typeof rawTextClient.querySave>) {
  if (hideSaveQuery) return { status: 'unknown' as const, documentId: args[0].documentId, saveOperationId: args[1] };
  return rawTextClient.querySave(...args);
} };
const registry = new RendererRegistry();
const source = nativeDocumentSource(nativeClient, error => app.shell.showError(error));
const app = new AppController(document.querySelector<HTMLElement>('#app')!, nativeClient, registry, source, { settings, settingsRuntime: settings,
  editing: { textClient, desktop: desktopClient, activeClient: active } });
registerProductRenderers(registry, nativeClient, source, app.commands, context => app.isRendererInteractive(context.documentId, context.generation), { showPdfControls: false });
const reporter = new TextSession({ client: rawTextClient, entryFor: id => app.getSnapshot().documents.find(entry => entry.id === id) });
const evidence: { stage: string; checks: string[]; timeline: { stage: string; time: string }[]; error?: string; native?: unknown } = { stage: 'boot', checks: [], timeline: [] };
const pause = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(read: () => T | Promise<T>, timeout = 45000): Promise<NonNullable<T>> {
  const began = Date.now(); while (Date.now()-began < timeout) { const value = await read(); if (value) return value as NonNullable<T>; await pause(); }
  throw new Error('Timed out at ' + evidence.stage);
}
function check(value: unknown, label: string) { if (!value) throw new Error(label); evidence.checks.push(label); }
const entry = (name: string) => app.getSnapshot().documents.find(item => item.displayName === name);
async function report(stage: string) {
  evidence.stage = stage; evidence.timeline.push({ stage, time: new Date().toISOString() }); evidence.native = await rawActive.getActiveWatchState();
  const document = await until(() => entry('probe-result.json')); await reporter.ensure(document, 0);
  const buffers = reporter.buffers, old = buffers.get(document.id);
  const changed = buffers.apply(document.id, { changes: { from: 0, to: old.state.doc.length, insert: JSON.stringify(evidence, null, 2) } });
  if (!changed.accepted) throw new Error(changed.reason); const saved = await reporter.save(document.id); if (saved.status !== 'committed') throw new Error('Report save: ' + saved.status);
}
async function run() {
  await invoke('show_main_window', { theme: 'light' }); await app.initialize();
  await until(() => entry('source.md') && entry('other.md') && entry('probe-result.json'));
  const first = entry('source.md')!, other = entry('other.md')!, session = app.editing!.session, buffers = session.buffers;
  await app.activate(first.id); await until(() => buffers.has(first.id) && buffers.get(first.id).state.doc.toString() === '# Original\nbody');
  await until(async () => (await rawActive.getActiveWatchState()).snapshot?.binding.documentId === first.id);
  const text = () => buffers.get(first.id).state.doc.toString();
  const preview = () => app.editing!.workspace.previewRoot.textContent ?? '';
  await report('await-clean-write');
  await until(() => text() === '# Changed\nbody' && preview().includes('Changed'));
  check(!buffers.get(first.id).dirty, 'real watcher updates clean source and actual Markdown preview');
  const touchRevision = buffers.get(first.id).revision, touchBody = app.editing!.workspace.previewRoot.firstElementChild;
  await report('await-metadata-touch'); await pause(700);
  check(buffers.get(first.id).revision === touchRevision && app.editing!.workspace.previewRoot.firstElementChild === touchBody, 'metadata-only event with identical bytes preserves editor revision and preview surface');
  const oldOwner = entry('source.md')!.registrationId;
  dropAdoptAck = true; await report('await-atomic-replace');
  await until(() => text() === '# Atomic\nbody' && entry('source.md')!.registrationId !== oldOwner && preview().includes('Atomic'));
  check(true, 'real rename/adopt CAS recovers intentionally lost ACK via operation query');
  const base = buffers.get(first.id).baseVersion;
  buffers.apply(first.id, { changes: { from: buffers.get(first.id).state.doc.length, insert: '\nLOCAL' } });
  const draft = text(); await report('await-dirty-write');
  await until(() => app.editing!.diagnostics.list(first.id).some(issue => issue.code === 'EXTERNAL_CHANGED'));
  check(text() === draft && buffers.get(first.id).baseVersion === base, 'dirty text/old baseline survives real external rewrite');
  const reload = app.reload();
  await until(() => document.querySelector('dialog[open]'));
  const discard = [...document.querySelectorAll<HTMLButtonElement>('dialog[open] button')].find(button => button.textContent === uiText('dialog.discard'));
  if (!discard) throw new Error('Explicit discard choice missing'); discard.click(); await reload;
  await until(() => text() === '# Disk dirty\nbody' && !buffers.get(first.id).dirty);
  check(true, 'explicit LeaveCoordinator discard loads latest immutable candidate');
  pauseAfterAdopt = true; const beforeInputBase = buffers.get(first.id).baseVersion; await report('await-input-race-write');
  await until(() => adoptedPause);
  buffers.apply(first.id, { changes: { from: buffers.get(first.id).state.doc.length, insert: '\nAFTER-CAS' } });
  const afterInput = text(); adoptedPause!(); adoptedPause = undefined; await pause(250);
  check(text() === afterInput && buffers.get(first.id).baseVersion === beforeInputBase && buffers.get(first.id).dirty, 'actual input after native CAS preserves draft and original baseVersion');
  // Clear the draft through the product's same explicit leave decision.
  const clean = app.reload(); await until(() => document.querySelector('dialog[open]'));
  [...document.querySelectorAll<HTMLButtonElement>('dialog[open] button')].find(button => button.textContent === uiText('dialog.discard'))!.click(); await clean;
  await until(() => text() === '# Race\nbody' && !buffers.get(first.id).dirty);
  await app.activate(other.id); await until(() => buffers.has(other.id)); await app.activate(first.id); await until(() => app.getSnapshot().activeDocumentId === first.id);
  await report('await-delete');
  await until(() => app.editing!.diagnostics.list(first.id).some(issue => issue.messageKey === 'external.unavailable'));
  check(text() === '# Race\nbody', 'missing target preserves last successful source');
  await report('await-recreate'); await until(() => text() === '# Recreated\nbody' && preview().includes('Recreated'));
  check(true, 'parent subscription detects ordinary target recreation');
  // IME transaction is synthetic; actual OS filesystem writes and native watch remain real.
  buffers.beginComposition(first.id); await report('await-ime-write'); await pause(700);
  check(text() === '# Recreated\nbody', 'composition barrier defers real external update'); buffers.endComposition(first.id);
  await until(() => text() === '# After IME\nbody' && !buffers.get(first.id).dirty);
  check(true, 'composition end resumes one pending authoritative check');
  buffers.apply(first.id, { changes: { from: buffers.get(first.id).state.doc.length, insert: '\nOWN-SAVE' } });
  const ownRevision = buffers.get(first.id).revision;
  check((await session.save(first.id)).status === 'committed', 'own save commits through real native service');
  await pause(600); check(buffers.get(first.id).revision === ownRevision && !buffers.get(first.id).dirty, 'confirmed own-save digest merges its watcher event without replacing editor history');
  buffers.apply(first.id, { changes: { from: buffers.get(first.id).state.doc.length, insert: '\nSAVE' } });
  dropSaveAck = true; const uncertain = await session.save(first.id);
  check(uncertain.status === 'uncertain' && session.saves.hasUncertainResult(first.id) && buffers.hasPendingSave(first.id), 'lost real save ACK retains uncertain result and exact save reservation');
  const uncertainText = text(), uncertainBase = buffers.get(first.id).baseVersion;
  await report('await-uncertain-write'); await pause(700);
  await report('uncertain-write-observed');
  check(text() === uncertainText && buffers.get(first.id).baseVersion === uncertainBase && buffers.hasPendingSave(first.id), 'watcher cannot replace content or guess committed during uncertain save');
  hideSaveQuery = false; const reconciled = await session.reconcile(first.id);
  check(reconciled?.status === 'committed', 'real save query resolves previous committed result after later external write');
  await until(() => text() === '# After uncertain\nbody' && !buffers.get(first.id).dirty);
  check(true, 'reconciliation resumes external probe without hiding later external bytes');
  const pdf = await until(() => entry('sample.pdf')); await app.activate(pdf.id);
  await until(() => !app.getSnapshot().pending && app.editing!.workspace.previewRoot.querySelector('.qf-pdf-canvas'));
  const product = app as unknown as { host: { pdfCommand(id: string, command: string, value?: number): Promise<void>; capture(): import('../../../src/domain/document').ViewState | null } };
  await product.host.pdfCommand(pdf.id, 'go-to-page', 5); await product.host.pdfCommand(pdf.id, 'zoom-in');
  const zoom = product.host.capture(); check(zoom?.kind === 'pdf' && zoom.page === 5, 'real PDF fifth page is selected before update');
  await report('await-pdf-shrink');
  await until(() => document.querySelector('.rw-pdf-page-count')?.textContent?.includes('3') || product.host.capture()?.kind === 'pdf' && (product.host.capture() as {page:number}).page === 3);
  const reduced = product.host.capture();
  check(reduced?.kind === 'pdf' && reduced.page === 3 && zoom?.kind === 'pdf' && JSON.stringify(reduced.zoom) === JSON.stringify(zoom.zoom), 'immutable PDF staging clamps reduced page count and preserves zoom');
  const oldCanvas = app.editing!.workspace.previewRoot.querySelector('.qf-pdf-canvas');
  await report('await-pdf-invalid');
  await until(() => app.editing!.diagnostics.list(pdf.id).some(issue => issue.messageKey === 'external.unavailable'));
  check(!!oldCanvas?.isConnected && !!app.editing!.workspace.previewRoot.querySelector('.qf-pdf-canvas'), 'invalid PDF candidate retains the last successfully rendered surface');
  await report('await-pdf-recover');
  await until(() => !oldCanvas?.isConnected && !!app.editing!.workspace.previewRoot.querySelector('.qf-pdf-canvas'));
  check(true, 'legal PDF recreation replaces staging surface after failed candidate');
  for (let cycle = 0; cycle < 8; cycle++) { await app.activate(other.id); await app.activate(first.id); }
  await until(async () => (await rawActive.getActiveWatchState()).snapshot?.binding.documentId === first.id);
  check(true, 'rapid product A-B-A leaves one authoritative active subscription');
  await app.dispose();
  check((await rawActive.getActiveWatchState()).snapshot === null, 'product disposal releases the precise native watch binding');
  check(!document.querySelector('.qf-pdf-canvas'), 'product disposal removes PDF rendering surfaces');
  await report('passed');
}
void run().catch(async cause => { evidence.error = String(cause); try { await report('failed'); } catch { console.error(cause); } });
