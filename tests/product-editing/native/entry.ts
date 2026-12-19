import '../../../src/style.css';
import { AppController } from '../../../src/app/controller';
import { TextSession } from '../../../src/app/text-session';
import { nativeClient } from '../../../src/native/client';
import { createTextNativeClient } from '../../../src/native/text-client';
import { desktopClient } from '../../../src/native/desktop-client';
import { nativeDocumentSource } from '../../../src/app/native-document-source';
import { RendererRegistry } from '../../../src/app/renderer-registry';
import { registerProductRenderers } from '../../../src/app/product-renderers';
import type { DocumentEntry } from '../../../src/domain/document';
const nativeTrace: { operation: string; state: string; time: string }[] = [];
function trace(operation: string, state: string): void { nativeTrace.push({ operation, state, time: new Date().toISOString() }); if (nativeTrace.length > 100) nativeTrace.shift(); }
async function observed<T>(operation: string, task: () => Promise<T>): Promise<T> {
  trace(operation, 'begin'); try { const result = await task(); trace(operation, 'ack'); return result; } catch (cause) { trace(operation, 'rejected'); throw cause; }
}
interface ObservedPromise { id: number; state: 'pending' | 'fulfilled' | 'rejected' }
const promises = new WeakMap<Promise<unknown>, ObservedPromise>(); let promiseId = 0;
function promiseInfo(value: Promise<unknown> | undefined, label: string): ObservedPromise | null {
  if (!value) return null;
  let info = promises.get(value);
  if (!info) {
    info = { id: ++promiseId, state: 'pending' }; promises.set(value, info); trace(label, 'pending');
    const observed = info;
    void value.then(() => { observed.state = 'fulfilled'; trace(label, 'fulfilled'); }, () => { observed.state = 'rejected'; trace(label, 'rejected'); });
  }
  return info;
}
let dropCancelAck = false, holdCloseCommit = false, heldCloseId: string | undefined;
const productClient = { ...nativeClient, async finishClose(requestId: string, exit: boolean): Promise<void> {
  if (exit && holdCloseCommit) { heldCloseId = requestId; trace('finish-close:true', 'held-before-native'); return new Promise<void>(() => {}); }
  await observed(`finish-close:${exit}`, () => nativeClient.finishClose(requestId, exit));
  if (!exit && dropCancelAck) { dropCancelAck = false; throw new Error('Test frontend dropped the ACK after real native cancellation'); }
}, saveSession: (...args: Parameters<typeof nativeClient.saveSession>) => observed('save-session', () => nativeClient.saveSession(...args)) };
const registry = new RendererRegistry(), rawTextClient = createTextNativeClient();
const textClient = { ...rawTextClient,
  releaseBaseline: (...args: Parameters<typeof rawTextClient.releaseBaseline>) => observed('release-baseline', () => rawTextClient.releaseBaseline(...args)),
  closeResources: (...args: Parameters<typeof rawTextClient.closeResources>) => observed('close-resources', () => rawTextClient.closeResources(...args)),
};
const source = nativeDocumentSource(productClient, error => app.shell.showError(error));
const app = new AppController(document.querySelector('#app')!, productClient, registry, source, { editing: { textClient, desktop: desktopClient } });
registerProductRenderers(registry, productClient, source, app.commands, context => app.isRendererInteractive(context.documentId, context.generation), { showPdfControls: false });
const waitObserver = app as unknown as { closeWait<T>(task: Promise<T>, operationId: string): Promise<T> };
const realCloseWait = waitObserver.closeWait.bind(app);
waitObserver.closeWait = <T>(task: Promise<T>, operationId: string): Promise<T> => {
  promiseInfo(task, `work:${operationId}`); const result = realCloseWait(task, operationId);
  promiseInfo(result, `deadline:${operationId}`); return result;
};
// Report telemetry owns a separate real TextSession so it can record a frozen product without mutating product buffers.
const reporter = new TextSession({ client: rawTextClient, entryFor: id => app.getSnapshot().documents.find(entry => entry.id === id) });
const result: Record<string, unknown> = { reportScope: 'independent authorized report TextSession; product buffers retain their actual freeze', stage: 'boot', checks: [], timeline: [], scope: 'default native services + real product Controller/workspace; synthetic scheduling, no physical input' };
const check = (ok: unknown, name: string) => { if (!ok) throw new Error(name); (result.checks as string[]).push(name); };
const pause = () => new Promise(resolve => setTimeout(resolve, 50));
async function until<T>(read: () => T | Promise<T>, timeout = 45000): Promise<NonNullable<T>> {
  const started = Date.now(); while (Date.now() - started < timeout) { const value = await read(); if (value) return value as NonNullable<T>; await pause(); }
  throw new Error('Timed out waiting for product state');
}
async function bounded<T>(task: Promise<T>, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([task, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(name + ' timed out')), 20000); })]); }
  finally { if (timer) clearTimeout(timer); }
}
const entry = (name: string) => app.getSnapshot().documents.find(entry => entry.displayName === name);
let reportEntry: DocumentEntry | undefined;
async function report(stage: string): Promise<void> {
  result.stage = stage;
  (result.timeline as unknown[]).push({ stage, time: new Date().toISOString() });
  const runtime = app.editing as unknown as { active?: { entry: DocumentEntry; domainGeneration: number; rendererGeneration: number; revision: number }; readyStamp?: unknown; previewFailure?: unknown };
  result.readiness = { target: runtime.active ? { documentId: runtime.active.entry.id, generation: runtime.active.domainGeneration, rendererGeneration: runtime.active.rendererGeneration, revision: runtime.active.revision } : null, readyStamp: runtime.readyStamp, error: runtime.previewFailure };
  result.fullscreenState = (app as unknown as { fullscreen?: { state: unknown } }).fullscreen?.state;
  const close = app as unknown as { closing: boolean; closeCommitted: boolean; closeEpoch: number; closeRequestId?: string; closeCancelRequested: boolean; closeCancelConfirmed: boolean; operations?: Promise<void>; readerTask?: Promise<void>; closeReaderBarrier?: Promise<void>; closePreviewCleanup?: Promise<void>; closeCleanup?: Promise<void> };
  result.closeActor = { closing: close.closing, committed: close.closeCommitted, epoch: close.closeEpoch, requestId: close.closeRequestId, cancelRequested: close.closeCancelRequested, cancelConfirmed: close.closeCancelConfirmed, operations: promiseInfo(close.operations, 'operations'), reader: promiseInfo(close.readerTask, 'reader'), readerBarrier: promiseInfo(close.closeReaderBarrier, 'reader-barrier'), previewCleanup: promiseInfo(close.closePreviewCleanup, 'preview-cleanup'), cleanup: promiseInfo(close.closeCleanup, 'committed-cleanup') };
  result.exit = { hidden: document.querySelector<HTMLElement>('.exit-panel')!.hidden, text: document.querySelector('.exit-panel p')!.textContent, buttons: [...document.querySelectorAll<HTMLButtonElement>('.exit-actions button')].map(button => button.textContent) };
  result.productBuffers = app.editing!.session.buffers.list(); result.frozen = app.editing!.session.buffers.mutationsFrozen;
  result.dialogPending = app.editing!.dialogs.pending; result.nativeTrace = nativeTrace.slice();
  reportEntry = entry('probe-result.json'); if (!reportEntry) throw new Error('Report registration missing');
  await reporter.ensure(reportEntry, app.getSnapshot().generation);
  const buffers = reporter.buffers, buffer = buffers.get(reportEntry.id);
  const applied = buffers.apply(reportEntry.id, { changes: { from: 0, to: buffer.state.doc.length, insert: JSON.stringify(result, null, 2) } });
  if (!applied.accepted) throw new Error(applied.reason);
  const saved = await reporter.save(reportEntry.id); if (saved.status !== 'committed') throw new Error('Report not committed: ' + saved.status);
}
async function activate(id: string): Promise<void> {
  await app.activate(id);
  await until(() => app.getSnapshot().activeDocumentId === id && !app.getSnapshot().pending && app.editing!.workspace.editor.documentId === id);
}
const clickChoice = async (label: string) => {
  await until(() => document.querySelector('dialog[open]'));
  const button = [...document.querySelectorAll<HTMLButtonElement>('dialog[open] button')].find(button => button.textContent === label);
  if (!button) throw new Error('Dialog choice not found: ' + label); button.click();
};
async function run(): Promise<void> {
  await bounded(app.initialize(), 'app initialize');
  await until(() => entry('source.md') && entry('probe-result.json'));
  await until(async () => (await desktopClient.listPendingOpenEvents()).events.length === 0);
  const sourceEntry = entry('source.md')!, id = sourceEntry.id, buffers = app.editing!.session.buffers;
  await activate(id);
  const editor = () => app.editing!.workspace.editor.view;
  const append = (text: string) => editor().dispatch({ changes: { from: editor().state.doc.length, insert: text } });
  result.window = { visibility: document.visibilityState, focus: document.hasFocus() };
  const original = buffers.get(id).state.doc.toString(), base = buffers.get(id).baseVersion, owner = entry('source.md')!.registrationId;
  check(original === '# Native\n\nbody\nfinal', 'strict UTF-8/BOM/mixed EOL load via TextSession');
  append('\n尾'); const firstDraft = buffers.get(id).state.doc.toString();
  check(buffers.get(id).dirty, 'real EditorView transaction marks dirty');
  await report('ready-repeat');
  await until(() => entry('source.md')!.registrationId !== owner);
  await until(() => app.getSnapshot().activeDocumentId === id && !app.getSnapshot().pending);
  check(buffers.get(id).state.doc.toString() === firstDraft && buffers.get(id).baseVersion === base, 'LaunchServices duplicate registration preserves draft and original baseline');
  const saved = await app.editing!.save(id); result.firstSave = saved.status;
  check(saved.status === 'committed' && !buffers.get(id).dirty, 'real native atomic save commits captured source bytes');
  append('\nsecond'); const conflictDraft = buffers.get(id).state.doc.toString(), ownerBeforeConflict = entry('source.md')!.registrationId;
  await report('ready-external');
  await until(() => entry('source.md')!.registrationId !== ownerBeforeConflict);
  await until(() => !app.getSnapshot().pending);
  const saving = app.editing!.save(id); await clickChoice('覆盖磁盘文件');
  const overwritten = await saving; result.overwrite = overwritten.status;
  check(overwritten.status === 'committed' && buffers.get(id).state.doc.toString() === conflictDraft, 'real external conflict requires explicit single-use overwrite choice');
  append('\nkeep-on-cancel'); const beforeCancel = buffers.get(id).state.doc.toString();
  const removing = app.close(id); await clickChoice('取消'); await removing;
  check(!!entry('source.md') && buffers.get(id).state.doc.toString() === beforeCancel, 'dirty remove cancel preserves source through real LeaveCoordinator');
  const ownerBeforeReload = entry('source.md')!.registrationId;
  await report('ready-reload');
  await until(() => entry('source.md')!.registrationId !== ownerBeforeReload);
  await until(() => !app.getSnapshot().pending);
  const reloading = app.reload(); await clickChoice('放弃修改'); await report('reload-committing'); await bounded(reloading, 'reload operation');
  await until(() => !app.getSnapshot().pending && buffers.get(id).state.doc.toString() === '# Reloaded\nnew');
  await report('reloaded');
  check(!buffers.get(id).dirty && buffers.get(id).baseVersion !== base, 'reload prepares actual disk snapshot before replacing draft and baseline');
  await report('ready-fullscreen');
  const foreground = await until(() => document.visibilityState === 'visible' && document.hasFocus(), 6000).catch(() => false);
  if (foreground) {
    const editorIdentity = editor();
    const fullscreen = document.querySelector<HTMLButtonElement>('button[aria-label="进入沉浸阅读模式"]');
    check(!!fullscreen && !fullscreen.disabled, 'real fullscreen entry is enabled');
    await report('fullscreen-preparing'); fullscreen!.click(); await report('fullscreen-requested');
    await until(async () => { const state = await bounded(desktopClient.getReaderFullscreenState(), 'get fullscreen state'); return state.actual && state.confirmed; });
    await report('fullscreen-active');
    check(getComputedStyle(document.querySelector('.rw-source')!).display === 'none', 'native fullscreen converges to rendered-only layout');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(async () => { const state = await bounded(desktopClient.getReaderFullscreenState(), 'get fullscreen state'); return !state.actual && state.confirmed; });
    await until(() => !document.querySelector('.app-shell')!.classList.contains('reader-fullscreen'));
    check(editor() === editorIdentity && getComputedStyle(document.querySelector('.rw-source')!).display !== 'none', 'fullscreen escape restores same editable source host');
    result.nativeFullscreen = 'passed';
  } else result.nativeFullscreen = { status: 'unverified', reason: 'LaunchServices foreground attempt did not make this WK document visible and focused', visibility: document.visibilityState, focus: document.hasFocus() };
  append('\nwindow-cancel'); const beforeWindowClose = buffers.get(id).state.doc.toString();
  dropCancelAck = true;
  await report('ready-window-close');
  await clickChoice('取消');
  const retryCancel = await until(() => [...document.querySelectorAll<HTMLButtonElement>('.exit-actions button')].find(button => button.textContent === '取消退出'));
  check(buffers.mutationsFrozen, 'real canceled native gate with lost ACK keeps editing frozen'); retryCancel.click();
  await until(() => !(app as unknown as { closing: boolean }).closing && !buffers.mutationsFrozen && !!entry('source.md'));
  check(buffers.get(id).state.doc.toString() === beforeWindowClose, 'real native quit request cancellation preserves dirty buffer');
  check(!buffers.mutationsFrozen, 'idempotent real native cancellation confirms a lost ACK and restores editing');
  holdCloseCommit = true; await report('ready-hung-window-close');
  await clickChoice('放弃修改'); await report('hung-close-choice'); await until(() => heldCloseId);
  await report('held-close-before-native');
  await until(() => [...document.querySelectorAll<HTMLButtonElement>('.exit-actions button')].some(button => button.textContent === '重试关闭'), 20000);
  check(buffers.mutationsFrozen, 'unexecuted hanging native true has a visible bounded recovery state');
  await report('held-close-recovery-visible');
  document.querySelectorAll<HTMLButtonElement>('.exit-actions button')[1].click();
  await until(() => !(app as unknown as { closing: boolean }).closing && buffers.has(id) && !app.getSnapshot().pending && app.editing!.workspace.editor.documentId === id);
  let lateTrueRejected = false;
  try { await nativeClient.finishClose(heldCloseId!, true); } catch (cause) { lateTrueRejected = !!cause && typeof cause === 'object' && 'error' in cause && (cause.error as { code?: string }).code === 'TOKEN_EXPIRED'; }
  check(lateTrueRejected, 'real native gate rejects old true after confirmed false cancellation');
  holdCloseCommit = false; append('\nfinal-discard');
  result.status = 'passed'; result.diskAfterReload = '# Reloaded\r\nnew';
  await report('passed');
  await clickChoice('放弃修改');
}
void run().catch(async cause => {
  result.status = 'failed'; result.error = String(cause);
  try { await report('failed'); } catch (reportFailure) { console.error('Probe report failure', reportFailure, result); }
});
