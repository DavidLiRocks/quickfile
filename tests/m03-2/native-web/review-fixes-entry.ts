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
import type { AdoptProbeResult } from '../../../src/contracts/v03';
import type { PreviewSearchTarget } from '../../../src/search/contracts';
import { uiText } from '../../../src/i18n/app';
const settings = await SettingsService.load(nativeSettingsPort(invoke)); settings.setLocale('en'); await settings.flush(); bindSettingsEnvironment(settings, ['en']);
const rawActive = createActiveDocumentClient(); let dropAdoptAck = false, pauseAfterAdopt = false;
let hideAdoptQuery = false, dropStopAck = false, dropSetAck = false, delayFailedSet = false;
let failedSetPause: (() => void) | undefined, lastAdopt: AdoptProbeResult | undefined;
let adoptedPause: (() => void) | undefined;
const active = { ...rawActive,
  async setActiveWatch(...args: Parameters<typeof rawActive.setActiveWatch>) {
    let result;
    try { result = await rawActive.setActiveWatch(...args); }
    catch (cause) { if (delayFailedSet) { delayFailedSet = false; await new Promise<void>(resolve => { failedSetPause = resolve; }); } throw cause; }
    if (!args[0].binding && dropStopAck) { dropStopAck = false; throw new Error('Dropped actual stop ACK'); }
    if (args[0].binding && dropSetAck) { dropSetAck = false; throw new Error('Dropped actual set ACK'); }
    return result;
  },
  async queryProbe(...args: Parameters<typeof rawActive.queryProbe>) {
    if (hideAdoptQuery) return { ...args[0], status: 'unknown' as const };
    return rawActive.queryProbe(...args);
  }, async adopt(...args: Parameters<typeof rawActive.adopt>) {
  const result = await rawActive.adopt(...args); lastAdopt = result;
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
const evidence: { stage: string; checks: string[]; timeline: { stage: string; time: string }[]; error?: string; native?: unknown; reviewObservations?: unknown[] } = { stage: 'boot', checks: [], timeline: [] };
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
  // Two real committed adoptions whose ACK/receipt are unavailable. Confirm
  // resources via native queries/range, rather than counting bridge calls.
  for (let cycle = 1; cycle <= 2; cycle++) {
    const old = buffers.get(first.id).baseVersion, oldText = text();
    hideAdoptQuery = true; dropAdoptAck = true;
    await report('await-owner-fallback-' + cycle);
    await until(() => session.hasUncertainOwnership(first.id));
    const unused = lastAdopt!;
    check(text() === oldText && buffers.get(first.id).baseVersion === old, 'unknown real adopt keeps original displayed bytes/base ' + cycle);
    check(await session.recoverExternalOwnership(first.id), 'unknown receipt resolves exact baseline owner ' + cycle);
    check(!session.hasUncertainOwnership(first.id) && buffers.get(first.id).baseVersion === old, 'owner recovery preserves old baseline ' + cycle);
    check((await rawActive.getBaselineOwner({ documentId: first.id, baseVersion: unused.lease.baseVersion! })).ownerRegistrationId === null, 'unused adopted baseline is actually released ' + cycle);
    let expired = false; try { await nativeClient.readRange(unused.lease.readToken, 0, 1); } catch { expired = true; }
    check(expired, 'unused adopted immutable read is actually expired ' + cycle);
    hideAdoptQuery = false; await app.reload();
    await until(() => text() === '# Owner fallback ' + cycle + '\nbody' && !buffers.get(first.id).dirty);
  }
  const pdf = await until(() => entry('sample.pdf')); await app.activate(pdf.id);
  await until(() => !app.getSnapshot().pending && app.editing!.workspace.previewRoot.querySelector('.qf-pdf-canvas'));
  const product = app as unknown as { host: { pdfCommand(id: string, command: string, value?: number): Promise<void>; capture(): import('../../../src/domain/document').ViewState | null; getSearchTarget(): PreviewSearchTarget | null; navigate(target: import('../../../src/domain/outline').OutlineTarget): Promise<void>; waitReady(signal: AbortSignal): Promise<void>; isRendererInteractive(id: string, generation: number): boolean } };
  await product.host.pdfCommand(pdf.id, 'go-to-page', 5); await product.host.pdfCommand(pdf.id, 'zoom-in');
  const zoom = product.host.capture(); check(zoom?.kind === 'pdf' && zoom.page === 5, 'real PDF fifth page is selected before update');
  const retainedSearch = product.host.getSearchTarget()!;
  const retainedResult = await retainedSearch.search({ text: 'QuickFile', caseSensitive: false, requestId: 'before-stage' });
  pauseAfterAdopt = true; await report('await-pdf-shrink');
  await until(() => adoptedPause);
  check(product.host.isRendererInteractive(pdf.id, retainedSearch.stamp.rendererGeneration), 'retained PDF authorizes its original renderer during staging');
  await product.host.pdfCommand(pdf.id, 'zoom-in'); await product.host.pdfCommand(pdf.id, 'zoom-out');
  check((await retainedSearch.navigate(retainedResult, 0)).accepted, 'retained PDF existing search navigation remains live during staging');
  await product.host.navigate({ kind: 'pdf', page: 5, x: null, y: null });
  adoptedPause!(); adoptedPause = undefined;
  await until(() => document.querySelector('.rw-pdf-page-count')?.textContent?.includes('3') || product.host.capture()?.kind === 'pdf' && (product.host.capture() as {page:number}).page === 3);
  const reduced = product.host.capture();
  check(reduced?.kind === 'pdf' && reduced.page === 3 && zoom?.kind === 'pdf' && JSON.stringify(reduced.zoom) === JSON.stringify(zoom.zoom), 'immutable PDF staging clamps reduced page count and preserves zoom');
  const oldCanvas = app.editing!.workspace.previewRoot.querySelector('.qf-pdf-canvas');
  const retainedRoot = oldCanvas?.closest('.qf-pdf');
  const oldSearch = product.host.getSearchTarget()!;
  const oldResult = await oldSearch.search({ text: 'QuickFile', caseSensitive: false, requestId: 'before-invalid' });
  await report('await-pdf-invalid');
  await until(() => app.editing!.diagnostics.list(pdf.id).some(issue => issue.messageKey === 'external.unavailable'));
  check(!!oldCanvas?.isConnected && !!app.editing!.workspace.previewRoot.querySelector('.qf-pdf-canvas'), 'invalid PDF candidate retains the last successfully rendered surface');
  const oldCanvasConnectedBeforeCommand = !!oldCanvas?.isConnected;
  let retainedPdfCommand: unknown = 'accepted';
  try { await product.host.pdfCommand(pdf.id, 'zoom-in'); } catch (cause) { retainedPdfCommand = String(cause); }
  (evidence.reviewObservations ??= []).push({ case: 'retained-pdf-command-after-invalid-candidate', oldCanvasConnected: oldCanvasConnectedBeforeCommand, oldCanvasConnectedAfterZoom: !!oldCanvas?.isConnected, commandResult: retainedPdfCommand });
  check(retainedPdfCommand === 'accepted', 'failed PDF retains actual zoom command');
  check(!!retainedRoot?.isConnected && app.editing!.workspace.previewRoot.querySelector('.qf-pdf') === retainedRoot, 'zoom repaints inside the same retained immutable PDF reader');
  await product.host.pdfCommand(pdf.id, 'go-to-page', 2); check(product.host.capture()?.kind === 'pdf' && (product.host.capture() as {page:number}).page === 2, 'failed PDF retains page navigation');
  check(product.host.getSearchTarget() === oldSearch && (await oldSearch.navigate(oldResult, 0)).accepted, 'failed PDF retains existing search capability');
  const newSearch = await product.host.getSearchTarget()!.search({ text: 'offline', caseSensitive: false, requestId: 'after-invalid' });
  check(newSearch.matches.length > 0 && (await oldSearch.navigate(newSearch, 0)).accepted, 'failed PDF supports fresh search and result navigation');
  await product.host.navigate({ kind: 'pdf', page: 3, x: null, y: null });
  check(product.host.capture()?.kind === 'pdf' && (product.host.capture() as {page:number}).page === 3, 'failed PDF retains outline page navigation');
  await product.host.waitReady(new AbortController().signal);
  check(true, 'retained PDF remains ready for fullscreen and capture after failed candidate');
  await report('await-pdf-recover');
  await until(() => !oldCanvas?.isConnected && !!app.editing!.workspace.previewRoot.querySelector('.qf-pdf-canvas'));
  check(true, 'legal PDF recreation replaces staging surface after failed candidate');
  check(!(await oldSearch.navigate(oldResult, 0)).accepted, 'successful replacement retires the old search authority');
  for (let cycle = 0; cycle < 8; cycle++) { await app.activate(other.id); await app.activate(first.id); }
  await until(async () => (await rawActive.getActiveWatchState()).snapshot?.binding.documentId === first.id);
  check(true, 'rapid product A-B-A leaves one authoritative active subscription');
  const unavailable = await until(() => entry('unavailable.md'));
  const watchBefore = await rawActive.getActiveWatchState();
  await report('await-unavailable-parent-remove');
  await until(async () => { try { const lease = await nativeClient.beginRead(unavailable.id, 0); await nativeClient.endRead(lease.readToken); return false; } catch { return true; } });
  await app.activate(unavailable.id); await pause(900);
  const watchAfter = await rawActive.getActiveWatchState();
  (evidence.reviewObservations ??= []).push({ case: 'switch-to-document-with-missing-parent', selected: app.getSnapshot().activeDocumentId, expectedActiveId: unavailable.id, previousId: watchBefore.snapshot?.binding.documentId, native: watchAfter });
  check(watchAfter.snapshot === null, 'failed B authorization retires the exact background A watch');
  await app.activate(first.id); await until(async () => (await rawActive.getActiveWatchState()).snapshot?.binding.documentId === first.id);
  dropStopAck = true; await app.activate(unavailable.id); await until(async () => (await rawActive.getActiveWatchState()).snapshot === null);
  check(true, 'failed B cleanup recovers lost actual stop ACK');
  dropSetAck = true; await app.activate(other.id); await until(async () => (await rawActive.getActiveWatchState()).snapshot?.binding.documentId === other.id); await pause(100);
  check((await rawActive.getActiveWatchState()).snapshot?.binding.documentId === other.id, 'later C set ACK loss recovers without an obsolete stop');
  await app.activate(first.id); await until(async () => (await rawActive.getActiveWatchState()).snapshot?.binding.documentId === first.id);
  delayFailedSet = true; await app.activate(unavailable.id); await until(() => failedSetPause);
  await app.activate(other.id); failedSetPause!(); failedSetPause = undefined;
  await until(async () => (await rawActive.getActiveWatchState()).snapshot?.binding.documentId === other.id); await pause(250);
  check((await rawActive.getActiveWatchState()).snapshot?.binding.documentId === other.id, 'late failed B callback cannot retire current C');
  await app.activate(first.id); await until(async () => (await rawActive.getActiveWatchState()).snapshot?.binding.documentId === first.id);
  await app.dispose();
  check((await rawActive.getActiveWatchState()).snapshot === null, 'product disposal releases the precise native watch binding');
  check(!document.querySelector('.qf-pdf-canvas'), 'product disposal removes PDF rendering surfaces');
  await report('passed');
}
void run().catch(async cause => { evidence.error = String(cause); try { await report('failed'); } catch { console.error(cause); } });
