import '../../../src/style.css';
import { invoke } from '@tauri-apps/api/core';
import { createBulkOpenEntry } from '../../../src/native/bulk-open-client';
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
import { bindSettingsEnvironment,readySettingsEnvironment } from '../../../src/settings/environment';
import type { AdoptProbeResult } from '../../../src/contracts/v03';
import type { PreviewSearchTarget } from '../../../src/search/contracts';
import { uiText } from '../../../src/i18n/app';
import type { ParsedMarkdown } from '../../../src/renderers/markdown/model';
const settings = await SettingsService.load(nativeSettingsPort(invoke)); settings.setLocale('en'); await settings.flush(); bindSettingsEnvironment(settings, ['en']);
await readySettingsEnvironment();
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
const bulk=createBulkOpenEntry(),retiredProgress:import('../../../src/contracts/v03-bulk').BulkProgress[]=[];
const retire:typeof bulk.retire=async request=>{const progress=await bulk.client.getState(request.batchId);const reply=await bulk.retire(request);retiredProgress.push(progress);return reply;};
const source = nativeDocumentSource(nativeClient, error => app.shell.showError(error));
const app = new AppController(document.querySelector<HTMLElement>('#app')!, nativeClient, registry, source, { settings, settingsRuntime: settings, bulk:{...bulk,retire},
  editing: { textClient, desktop: desktopClient, activeClient: active } });
registerProductRenderers(registry, nativeClient, source, app.commands, context => app.isRendererInteractive(context.documentId, context.generation), { showPdfControls: false });
const reporter = new TextSession({ client: rawTextClient, entryFor: id => app.getSnapshot().documents.find(entry => entry.id === id) });
const evidence: { stage: string; checks: string[]; timeline: { stage: string; time: string }[]; error?: string; native?: unknown; page?: unknown; reviewObservations?: unknown[] } = { stage: 'boot', checks: [], timeline: [] };
const pause = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(read: () => T | Promise<T>, timeout = 45000): Promise<NonNullable<T>> {
  const began = Date.now(); while (Date.now()-began < timeout) { const value = await read(); if (value) return value as NonNullable<T>; await pause(); }
  throw new Error('Timed out at ' + evidence.stage);
}
function check(value: unknown, label: string) { if (!value) throw new Error(label); evidence.checks.push(label); }
const entry = (name: string) => app.getSnapshot().documents.find(item => item.displayName === name);
async function report(stage: string) {
  evidence.stage = stage; evidence.timeline.push({ stage, time: new Date().toISOString() }); evidence.native = await rawActive.getActiveWatchState();
  evidence.page = { hidden: document.hidden, visibilityState: document.visibilityState, focused: document.hasFocus() };
  const reportEntry = await until(() => entry('probe-result.json')); await reporter.ensure(reportEntry, 0);
  const buffers = reporter.buffers, old = buffers.get(reportEntry.id);
  const changed = buffers.apply(reportEntry.id, { changes: { from: 0, to: old.state.doc.length, insert: JSON.stringify(evidence, null, 2) } });
  if (!changed.accepted) throw new Error(changed.reason); const saved = await reporter.save(reportEntry.id); if (saved.status !== 'committed') throw new Error('Report save: ' + saved.status);
}
async function run() {
  await invoke('show_main_window', { theme: 'light' }); await app.initialize(); await report('initialized');
  await until(() => !document.hidden && document.hasFocus());
  await until(() => entry('source.md') && entry('other.md') && entry('probe-result.json'));
  await until(()=>app.getSnapshot().documents.length===1000);
  check(retiredProgress.some(batch=>batch.totalInputs===1000&&batch.status==='completed'),'M5 actual native bulk 1000-entry library committed and safely retired before M2/M4 combined regressions');
  await report('first-check');
  check(document.querySelectorAll('[data-document-id]').length<=200,'joint thousand-entry library has bounded Shell row DOM');
  const first = entry('source.md')!, other = entry('other.md')!, session = app.editing!.session, buffers = session.buffers;
  await app.activate(first.id); await until(() => buffers.has(first.id) && buffers.get(first.id).state.doc.toString() === '# Original\nbody');
  await until(async () => (await rawActive.getActiveWatchState()).snapshot?.binding.documentId === first.id);
  await until(() => app.isInteractive(first.id, app.getSnapshot().generation));
  const workspace = app.editing!.workspace;
  const currentParsed = () => (app.editing as unknown as { preview: { committed?: { adapter?: { parsed?: ParsedMarkdown } } } }).preview.committed?.adapter?.parsed;
  const initialParsed = currentParsed(), initialParsedVersion = buffers.get(first.id).baseVersion, initialParsedRevision = buffers.get(first.id).revision;
  check(!workspace.editor.mounted && !document.querySelector('.rw-source .cm-editor'), 'initial real native Markdown preview is interactive without a physical source EditorView');
  const beforeMount = buffers.get(first.id), beforeDoc = beforeMount.state.doc, beforeSelection = beforeMount.state.selection, beforeBase = beforeMount.baseVersion;
  [...document.querySelectorAll<HTMLButtonElement>('.rw-modes button')].find(button => button.dataset.label === uiText('mode.source'))!.click();
  await until(() => workspace.editor.mounted && workspace.editor.documentId === first.id);
  check(workspace.editor.view.state.doc === beforeDoc && workspace.editor.view.state.selection.eq(beforeSelection) && buffers.get(first.id).baseVersion === beforeBase && !buffers.get(first.id).dirty, 'explicit native-WK source mode ensures the exact existing buffer, selection and baseline');
  const firstView = workspace.editor.view;
  [...document.querySelectorAll<HTMLButtonElement>('.rw-modes button')].find(button => button.dataset.label === uiText('mode.preview'))!.click();
  check(workspace.editor.view === firstView && document.querySelectorAll('.rw-source .cm-editor').length === 1, 'returning to real preview reuses the single mounted source view');
  const initialEditorState=buffers.get(first.id).state,initialDocumentCount=app.getSnapshot().documents.length;
  app.commands.dispatch({command:'settings',operationId:crypto.randomUUID()},'native');
  app.commands.dispatch({command:'close',operationId:crypto.randomUUID()},'native');
  await pause(150);
  check(!document.querySelector('dialog.qf-settings[open]')&&app.getSnapshot().documents.length===initialDocumentCount,'first lazy settings import then immediate native CmdW closes intent without document close or late modal');
  check(buffers.get(first.id).state===initialEditorState,'late settings module preserves exact existing editor state');
  const reader=app as unknown as {host:{findPreview(id:string):void;closeFind():void}};
  reader.host.findPreview(first.id);await app.activate(other.id);await until(()=>app.isInteractive(other.id,app.getSnapshot().generation));
  check(!document.querySelector('.qf-preview-find'),'navigation during first Find import prevents stale popover/focus');
  await app.activate(first.id);await until(()=>app.isInteractive(first.id,app.getSnapshot().generation));
  check(!!initialParsed && currentParsed() === initialParsed && buffers.get(first.id).baseVersion === initialParsedVersion && buffers.get(first.id).revision === initialParsedRevision, 'real native-WK return to unchanged document/base/revision reuses the exact private canonical Markdown model; no invented hit count');
  reader.host.findPreview(first.id);const findInput=await until(()=>document.querySelector<HTMLInputElement>('.qf-preview-find input[type="search"]'));
  findInput.value='Original';findInput.dispatchEvent(new Event('input'));await until(()=>document.querySelector('.qf-preview-find output')?.textContent?.includes('1'));
  check(true,'first actual lazy Find module performs search on current body');reader.host.closeFind();
  const linkLease=await nativeClient.beginRead(first.id,app.getSnapshot().generation);
  const link=await nativeClient.registerLink(linkLease.readToken,'other.md');
  app.commands.beginLinkIntent();const context={documentId:first.id,generation:app.getSnapshot().generation,signal:new AbortController().signal,resources:{own(){},async dispose(){}},publish(){}};
  const facade=app.commands.links(nativeClient,context,()=>app.isInteractive(first.id,context.generation));
  const gesture=await facade.issueLinkGesture(linkLease.readToken,link.linkId);
  const linked=await facade.resolveDocumentLink(linkLease.readToken,link.linkId,gesture);
  check(linked.id===other.id&&app.getSnapshot().activeDocumentId===other.id,'actual single-use local link uses native bulk ACK and publishes target');
  check(retiredProgress.some(batch=>batch.origin==='link'&&batch.status==='completed'),'native link intent has its own stamped completed receipt before safe retirement');
  await nativeClient.endRead(linkLease.readToken);await app.activate(first.id);await until(()=>app.isInteractive(first.id,app.getSnapshot().generation));
  const text = () => buffers.get(first.id).state.doc.toString();
  const preview = () => app.editing!.workspace.previewRoot.textContent ?? '';
  await report('await-clean-write');
  await until(() => text() === '# Changed\nbody' && preview().includes('Changed'));
  await until(() => app.isInteractive(first.id,app.getSnapshot().generation));
  check(!!currentParsed() && currentParsed() !== initialParsed && initialParsed?.text === '# Original\nbody' && currentParsed()?.text === '# Changed\nbody', 'real external replacement changes parsed model while prior canonical content remains immutable');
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
  const draft = text(), bulkOwner=entry('source.md')!.registrationId;
  const pendingReload=app.reload();await until(()=>app.editing!.dialogs.pending);app.editing!.dialogs.close();await pendingReload;
  check(text()===draft&&buffers.get(first.id).dirty&&buffers.get(first.id).baseVersion===base,'close during first lazy dirty-decision import cancels without discarding or saving draft');
  await report('await-dirty-bulk');
  await until(()=>retiredProgress.filter(batch=>batch.totalInputs===1000&&batch.status==='completed').length===2);
  check(text()===draft&&buffers.get(first.id).baseVersion===base&&entry('source.md')!.registrationId===bulkOwner,'duplicate bulk ACK preserves actual M2 dirty bytes/base/exact owner in thousand library');
  await app.activate(first.id);await until(()=>app.isInteractive(first.id,app.getSnapshot().generation));
  await report('await-dirty-write');
  await until(() => app.editing!.diagnostics.list(first.id).some(issue => issue.code === 'EXTERNAL_CHANGED'));
  check(text() === draft && buffers.get(first.id).baseVersion === base, 'dirty text/old baseline survives real external rewrite');
  const diagnosticButton = [...document.querySelectorAll<HTMLButtonElement>('.toolbar-end button')].find(button => button.dataset.label === uiText('toolbar.diagnostics'))!;
  diagnosticButton.click(); await until(() => document.querySelector('.rw-diagnostics li'));
  check(!!document.querySelector('.rw-diagnostic-details dd') && text() === draft && buffers.get(first.id).baseVersion === base, 'first real native-WK diagnostic detail import renders the saved issue without changing dirty bytes or baseline');
  diagnosticButton.click();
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
  const fullscreen=(app as unknown as {fullscreen:{enter():Promise<boolean>}}).fullscreen;
  check(await fullscreen.enter(),'real WK reader enters actual native fullscreen via production coordinator');
  check((await desktopClient.getReaderFullscreenState()).actual,'actual native fullscreen state confirms entry');
  const documentCount=app.getSnapshot().documents.length;
  app.commands.dispatch({command:'settings',operationId:crypto.randomUUID()},'native');
  const dialog=await until(()=>document.querySelector<HTMLDialogElement>('dialog.qf-settings[open]'));
  check(!(await desktopClient.getReaderFullscreenState()).actual,'settings native-command adapter exits actual fullscreen before modal');
  const theme=dialog.querySelector<HTMLSelectElement>('select[id$="-theme"]')!,locale=dialog.querySelector<HTMLSelectElement>('select[id$="-locale"]')!;
  theme.value='dark';theme.dispatchEvent(new Event('change'));locale.value='ar';locale.dispatchEvent(new Event('change'));await settings.flush();await readySettingsEnvironment();
  check(dialog.dir==='rtl'&&document.documentElement.dataset.theme==='dark','actual settings dialog updates Arabic RTL and dark theme in combined app');
  const stored=await invoke<import('../../../src/contracts/v03').SettingsReadResult>('read_app_settings');
  check(stored.value.theme==='dark'&&stored.value.locale==='ar','native settings file confirms real UI changes');
  app.commands.dispatch({command:'close',operationId:crypto.randomUUID()},'native');await until(()=>!dialog.open);
  check(app.getSnapshot().documents.length===documentCount,'native close command consumes settings modal without closing a document');
  settings.setLocale('en');settings.setTheme('light');await settings.flush();
  await app.dispose();
  check((await rawActive.getActiveWatchState()).snapshot === null, 'product disposal releases the precise native watch binding');
  check(!document.querySelector('.qf-pdf-canvas'), 'product disposal removes PDF rendering surfaces');
  await report('passed');
}
void run().catch(async cause => { evidence.error = String(cause); try { await report('failed'); } catch { console.error(cause); } });
