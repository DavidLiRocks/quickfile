import { chromium, webkit } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const base = new URL('./', import.meta.url), root = new URL('../../../../../', base);
const selected = process.argv[2] ?? '', outputName = process.argv[3] ?? 'close-boundaries-corrected-result.json';
if (outputName.includes('/') || !outputName.endsWith('.json')) throw new Error('Use an evidence basename ending in .json');
const scoped = ['src/app/controller.ts', 'src/ui/document-dialogs.ts', 'src/app/leave-coordinator.ts', 'src/app/editing-runtime.ts', 'src/app/product-reader.ts', 'src/app/text-session.ts', 'src/editor/buffers.ts', 'src/session/coordinator.ts', 'src-tauri/src/main.rs'];
const fingerprint = async () => Object.fromEntries(await Promise.all(scoped.map(async name => [name, createHash('sha256').update(await readFile(new URL(name, root))).digest('hex')])));
const before = await fingerprint(), results = [];
assert.equal(before['src/app/controller.ts'], process.env.M4B_REVIEW_CONTROLLER_SHA256 ?? 'ce08de96c8e9f6875c230f27eba355603bc3035db63b6a62022f7ae45313dd41');
assert.equal(before['src/ui/document-dialogs.ts'], 'b0351dec1defc42e6326c1bda717cd1b1b37966714849e927dae17f3c3066040');
async function start(browser) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:1496/docs/0.2/implementation/review-m02-2d-attachments/m4b-final-20261201/fixture.html');
  await page.waitForFunction(() => window.productTest); await page.evaluate(() => window.productTest.open(['other', 'md']));
  await page.waitForFunction(() => !window.productTest.snapshot().pending); await page.evaluate(() => window.productTest.app().flush());
  await page.evaluate(() => {
    const t = window.productTest, client = t.transport().client;
    window.closeReview = { pending: 'A', canceled: [], allowed: false, calls: [], clears: 0, releases: 0, flushes: 0 };
    client.finishClose = async (id, exit) => {
      const r = window.closeReview; r.calls.push({ id, exit });
      if (r.canceled.includes(id)) { if (exit) throw 'TOKEN_EXPIRED'; return; }
      if (r.pending !== id) throw 'TOKEN_EXPIRED';
      r.pending = null; if (exit) r.allowed = true; else r.canceled.push(id);
    };
    const clear = t.app().host.clear.bind(t.app().host), release = t.transport().textClient.releaseBaseline.bind(t.transport().textClient), flush = t.app().flush.bind(t.app());
    t.app().host.clear = (...args) => { window.closeReview.clears++; return clear(...args); };
    t.transport().textClient.releaseBaseline = (...args) => { window.closeReview.releases++; return release(...args); };
    t.app().flush = (...args) => { window.closeReview.flushes++; return flush(...args); };
  });
  return { page, errors };
}
const cases = {
  async 'host-clear-retry-shares-one-work-and-cancel-waits-for-exact-clear' (page) {
    await page.clock.install();
    await page.evaluate(() => {
      const app = window.productTest.app(), original = app.host.clear.bind(app.host);
      app.host.clear = (...args) => { window.hostClearCalls = (window.hostClearCalls ?? 0) + 1; return new Promise(resolve => { window.releaseExactClear = () => original(...args).then(resolve); }); };
      void app.requestClose('A');
    });
    await page.waitForFunction(() => window.hostClearCalls === 1); await page.clock.runFor(6100);
    await page.getByRole('button', { name: '重试关闭', exact: true }).click(); await page.clock.runFor(6100);
    assert.equal(await page.evaluate(() => window.hostClearCalls), 1);
    await page.getByRole('button', { name: '取消退出', exact: true }).click(); await page.clock.runFor(6100);
    const waiting = await page.evaluate(() => ({ state: window.closeReview, frozen: window.productTest.app().editing.session.buffers.mutationsFrozen,
      buffers: window.productTest.app().editing.session.buffers.list(), buttons: [...document.querySelectorAll('.exit-panel button')].map(button => button.textContent) }));
    assert.equal(waiting.frozen, true); assert.deepEqual(waiting.buffers, []); assert.deepEqual(waiting.buttons, ['重试恢复', '取消退出']); assert.equal(waiting.state.allowed, false);
    await page.evaluate(() => window.releaseExactClear());
    await page.getByRole('button', { name: '重试恢复', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.exit-panel').hidden && window.productTest.app().editing.workspace.editor.documentId === 'md');
    await page.clock.runFor(10000);
    const after = await page.evaluate(() => ({ calls: window.closeReview.calls, clearCalls: window.hostClearCalls, frozen: window.productTest.app().editing.session.buffers.mutationsFrozen, buffer: window.productTest.buffer('md') }));
    assert.equal(after.clearCalls, 1); assert.equal(after.frozen, false); assert.ok(after.calls.every(call => !call.exit)); return { waiting, after };
  },
  async 'operations-owner-transfer-deadline-does-not-resume-old-close-after-cancel' (page) {
    const original = await page.evaluate(() => { const t = window.productTest; t.app().editing.session.buffers.apply('md', { changes: { from: 0, insert: 'keep operations ' } }); return t.buffer('md'); });
    await page.clock.install();
    await page.evaluate(() => {
      const t = window.productTest, client = t.transport().textClient, transfer = client.transferBaseline.bind(client);
      client.transferBaseline = (...args) => { window.transferEntered = true; return new Promise(resolve => { window.releaseTransfer = () => transfer(...args).then(resolve); }); };
      void t.repeat('md');
    });
    await page.waitForFunction(() => window.transferEntered); await page.evaluate(() => { void window.productTest.app().requestClose('A'); });
    await page.clock.runFor(6100); await page.getByRole('button', { name: '取消退出', exact: true }).click();
    await page.clock.runFor(6100); await page.getByRole('button', { name: '重试恢复', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.productTest.app().editing.session.buffers.mutationsFrozen), true);
    await page.evaluate(() => window.releaseTransfer());
    await page.waitForFunction(() => window.productTest.snapshot().pending === null);
    await page.getByRole('button', { name: '重试恢复', exact: true }).click(); await page.waitForFunction(() => document.querySelector('.exit-panel').hidden);
    await page.clock.runFor(10000);
    const after = await page.evaluate(() => ({ buffer: window.productTest.buffer('md'), gate: window.closeReview }));
    assert.deepEqual(after.buffer, original); assert.deepEqual(after.gate.calls, [{ id: 'A', exit: false }, { id: 'A', exit: false }]); assert.equal(after.gate.clears, 0); return { original, after };
  },
  async 'reader-deadline-native-false-keeps-freeze-until-read-barrier-settles' (page) {
    const md = await page.evaluate(() => { const t = window.productTest; t.app().editing.session.buffers.apply('md', { changes: { from: 0, insert: 'retained md ' } }); return t.buffer('md'); });
    await page.clock.install();
    await page.evaluate(() => { const t = window.productTest; t.holdRead('plain'); void t.open(['plain']); });
    await page.waitForFunction(() => window.productTest.snapshot().activeDocumentId === 'plain' && window.productTest.counts().textReads >= 2);
    await page.evaluate(() => { void window.productTest.app().requestClose('A'); }); await page.clock.runFor(6100);
    await page.getByRole('button', { name: '取消退出', exact: true }).click(); await page.clock.runFor(6100);
    const waiting = await page.evaluate(() => ({ frozen: window.productTest.app().editing.session.buffers.mutationsFrozen, gate: window.closeReview,
      buttons: [...document.querySelectorAll('.exit-panel button')].map(button => button.textContent), md: window.productTest.buffer('md') }));
    assert.equal(waiting.frozen, true); assert.deepEqual(waiting.buttons, ['重试恢复', '取消退出']); assert.deepEqual(waiting.md, md);
    await page.evaluate(() => window.productTest.holdRead(null));
    await page.waitForFunction(() => window.productTest.snapshot().pending === null);
    await page.getByRole('button', { name: '重试恢复', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.exit-panel').hidden && window.productTest.app().editing.workspace.editor.documentId === 'plain');
    await page.clock.runFor(1000);
    const after = await page.evaluate(() => ({ md: window.productTest.buffer('md'), plain: window.productTest.buffer('plain'), gate: window.closeReview, frozen: window.productTest.app().editing.session.buffers.mutationsFrozen }));
    assert.deepEqual(after.md, md); assert.match(after.plain.text, /Plain text/); assert.equal(after.frozen, false); assert.ok(after.gate.calls.every(call => !call.exit)); return { waiting, after };
  },
  async 'precommit-owner-flush-timeout-cancel-fences-late-session-flush' (page) {
    const beforeBuffer = await page.evaluate(() => window.productTest.buffer('md')); await page.clock.install();
    await page.evaluate(() => {
      const session = window.productTest.app().editing.session, original = session.flushOwnership.bind(session); let once = true;
      session.flushOwnership = () => { if (!once) return original(); once = false; window.precommitEntered = true; return new Promise(resolve => { window.releasePrecommit = () => original().then(resolve); }); };
      void window.productTest.app().requestClose('A');
    });
    await page.waitForFunction(() => window.precommitEntered); await page.clock.runFor(6100);
    await page.getByRole('button', { name: '取消退出', exact: true }).click(); await page.waitForFunction(() => document.querySelector('.exit-panel').hidden);
    await page.evaluate(() => window.releasePrecommit()); await page.clock.runFor(10000);
    const after = await page.evaluate(() => ({ buffer: window.productTest.buffer('md'), gate: window.closeReview }));
    assert.deepEqual(after.buffer, beforeBuffer); assert.equal(after.gate.flushes, 0); assert.equal(after.gate.releases, 0); assert.equal(after.gate.clears, 0); assert.deepEqual(after.gate.calls, [{ id: 'A', exit: false }]); return after;
  },
  async 'new-native-gate-during-save-session-invalidates-final-async-guard' (page) {
    const beforeBuffer = await page.evaluate(() => window.productTest.buffer('md'));
    await page.evaluate(() => {
      const t = window.productTest, client = t.transport().client, original = client.saveSession.bind(client); let first = true;
      client.saveSession = (...args) => { if (!first) return original(...args); first = false; window.sessionEntered = true; return new Promise(resolve => { window.releaseSessionWriter = () => original(...args).then(resolve); }); };
      void t.app().pin('md'); void t.app().requestClose('A');
    });
    await page.waitForFunction(() => window.sessionEntered && window.productTest.app().editing.session.buffers.mutationsFrozen);
    await page.evaluate(() => { window.closeReview.pending = 'B'; void window.productTest.app().requestClose('B'); window.releaseSessionWriter(); });
    await page.evaluate(() => window.productTest.app().flush());
    const fenced = await page.evaluate(() => ({ buffer: window.productTest.buffer('md'), gate: window.closeReview }));
    assert.deepEqual(fenced.buffer, beforeBuffer); assert.equal(fenced.gate.releases, 0); assert.equal(fenced.gate.clears, 0); assert.deepEqual(fenced.gate.calls, []);
    await page.getByRole('button', { name: '取消退出', exact: true }).click(); await page.waitForFunction(() => document.querySelector('.exit-panel').hidden);
    const after = await page.evaluate(() => ({ buffer: window.productTest.buffer('md'), gate: window.closeReview }));
    assert.deepEqual(after.buffer, beforeBuffer); assert.deepEqual(after.gate.calls, [{ id: 'B', exit: false }]); return { fenced, after };
  },
  async 'new-gate-after-last-beforeCommit-await-is-rejected-by-synchronous-commit-fence' (page) {
    const beforeBuffer = await page.evaluate(() => window.productTest.buffer('md'));
    await page.evaluate(() => {
      const app = window.productTest.app(), original = app.leave.options.beforeCommit;
      app.leave.options.beforeCommit = async intent => {
        await original(intent); // Last async guards and fence have already run.
        window.closeReview.pending = 'B'; void app.requestClose('B'); window.commitFenceInjected = true;
      };
      void app.requestClose('A');
    });
    await page.waitForFunction(() => window.commitFenceInjected);
    await page.getByRole('button', { name: '取消退出', exact: true }).waitFor();
    const fenced = await page.evaluate(() => ({ buffer: window.productTest.buffer('md'), gate: window.closeReview }));
    assert.deepEqual(fenced.buffer, beforeBuffer); assert.equal(fenced.gate.releases, 0); assert.equal(fenced.gate.clears, 0); assert.deepEqual(fenced.gate.calls, []);
    await page.getByRole('button', { name: '取消退出', exact: true }).click(); await page.waitForFunction(() => document.querySelector('.exit-panel').hidden); return fenced;
  },
  async 'human-dirty-remove-and-subsequent-window-decision-survive-sixty-seconds-each' (page) {
    const original = await page.evaluate(async () => {
      const t = window.productTest; t.app().editing.session.buffers.apply('md', { changes: { from: 0, insert: 'human md ' } }); const before = t.buffer('md');
      await t.app().activate('other'); return before;
    });
    await page.waitForFunction(() => window.productTest.app().editing.workspace.editor.documentId === 'other');
    await page.evaluate(() => { const t = window.productTest; t.app().editing.session.buffers.apply('other', { changes: { from: 0, insert: 'human other ' } }); void t.app().close('other'); });
    const modal = page.locator('dialog[open]'); await modal.waitFor(); const firstId = await modal.getAttribute('aria-labelledby');
    await page.clock.install(); await page.evaluate(() => { void window.productTest.app().requestClose('A'); }); await page.clock.runFor(60000);
    assert.equal(await modal.getAttribute('aria-labelledby'), firstId); assert.match(await modal.textContent(), /other.md/);
    assert.equal(await page.locator('.exit-panel').isHidden(), true); assert.equal(await page.evaluate(() => window.productTest.app().editing.dialogs.pending), true);
    await modal.getByRole('button', { name: '放弃修改', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent.includes('md.md'));
    const secondId = await modal.getAttribute('aria-labelledby'); await page.clock.runFor(60000);
    assert.equal(await modal.getAttribute('aria-labelledby'), secondId); assert.equal(await page.locator('.exit-panel').isHidden(), true);
    await modal.getByRole('button', { name: '取消', exact: true }).click(); await page.waitForFunction(() => document.querySelector('.exit-panel').hidden && !window.productTest.app().editing.dialogs.pending);
    const after = await page.evaluate(() => ({ buffer: window.productTest.buffer('md'), gate: window.closeReview, frozen: window.productTest.app().editing.session.buffers.mutationsFrozen }));
    assert.deepEqual(after.buffer, original); assert.equal(after.frozen, false); assert.deepEqual(after.gate.calls, [{ id: 'A', exit: false }]); return { firstId, secondId, after };
  },
  async 'DocumentDialogs-pending-and-whenSettled-observe-current-decision-without-authorizing-choice' (page) {
    const result = await page.evaluate(async () => {
      const { DocumentDialogs } = await import('/src/ui/document-dialogs.ts'); const dialogs = new DocumentDialogs();
      const initial = dialogs.pending; await dialogs.whenSettled();
      const first = dialogs.conflict({ documentId: 'review-dialog' }), observed = dialogs.whenSettled();
      const samePromise = observed === dialogs.whenSettled(); const firstPending = dialogs.pending;
      let observations = 0; void observed.then(() => observations++); void observed.then(() => observations++);
      const second = dialogs.unresolved({ message: 'Second explicit human decision' }); const firstChoice = await first; await observed;
      const pendingSecond = dialogs.pending, secondTitle = document.querySelector('dialog[open]').textContent;
      dialogs.close(); const secondChoice = await second; await dialogs.whenSettled();
      const afterClose = dialogs.pending; const third = dialogs.conflict({ documentId: 'last' }); dialogs.dispose();
      const thirdChoice = await third; const afterDispose = await dialogs.conflict({ documentId: 'disposed' });
      return { initial, samePromise, firstPending, firstChoice, observations, pendingSecond, secondTitle, secondChoice, afterClose, thirdChoice, afterDispose, pending: dialogs.pending, modalCount: document.querySelectorAll('dialog[open]').length };
    });
    assert.equal(result.initial, false); assert.equal(result.samePromise, true); assert.equal(result.firstPending, true); assert.equal(result.firstChoice, 'cancel');
    assert.equal(result.observations, 2); assert.equal(result.pendingSecond, true); assert.match(result.secondTitle, /Second explicit/);
    assert.equal(result.secondChoice, 'cancel'); assert.equal(result.afterClose, false); assert.equal(result.thirdChoice, 'cancel'); assert.equal(result.afterDispose, 'cancel'); assert.equal(result.pending, false); assert.equal(result.modalCount, 0); return result;
  },
  async 'existing-dirty-remove-hung-clear-joins-window-cancel-reader-barrier' (page) {
    const retainedDraft = await page.evaluate(async () => {
      const t = window.productTest; t.app().editing.session.buffers.apply('md', { changes: { from: 0, insert: 'retained after prior remove ' } });
      const draft = t.buffer('md'); await t.app().activate('other'); return draft;
    });
    await page.waitForFunction(() => window.productTest.app().editing.workspace.editor.documentId === 'other' && !window.productTest.snapshot().pending);
    await page.evaluate(() => {
      const t = window.productTest, text = t.transport().textClient, original = text.closeResources.bind(text);
      text.closeResources = (...args) => { window.oldRemoveClearEntered = true; return new Promise(resolve => { window.releaseOldRemoveClear = () => original(...args).then(resolve); }); };
      t.app().editing.session.buffers.apply('other', { changes: { from: 0, insert: 'remove this draft ' } }); void t.app().close('other');
    });
    const modal = page.locator('dialog[open]'); await modal.waitFor(); await page.clock.install();
    await page.evaluate(() => { void window.productTest.app().requestClose('A'); });
    await modal.getByRole('button', { name: '放弃修改', exact: true }).click(); await page.waitForFunction(() => window.oldRemoveClearEntered);
    await page.clock.runFor(6100); await page.getByRole('button', { name: '取消退出', exact: true }).click(); await page.clock.runFor(6100);
    const waiting = await page.evaluate(() => ({ gate: window.closeReview, frozen: window.productTest.app().editing.session.buffers.mutationsFrozen,
      editor: window.productTest.app().editing.workspace.editor.documentId ?? null, active: window.productTest.snapshot().activeDocumentId,
      pending: window.productTest.snapshot().pending, hidden: document.querySelector('.exit-panel').hidden,
      buttons: [...document.querySelectorAll('.exit-panel button')].map(button => button.textContent) }));
    assert.equal(waiting.gate.allowed, false); assert.ok(waiting.gate.calls.some(call => call.exit === false));
    if (!waiting.frozen || waiting.hidden) {
      const restoredBeforeOldClear = await page.evaluate(() => {
        const t = window.productTest, workspace = t.app().editing.workspace, editor = workspace.editor;
        window.earlyRestoredView = editor.view; window.lateWorkspaceCalls = [];
        const original = workspace.setDocument.bind(workspace);
        workspace.setDocument = (...args) => { window.lateWorkspaceCalls.push({ target: args[0]?.id ?? null, priorEditor: workspace.editor.documentId ?? null }); return original(...args); };
        editor.view.focus(); editor.view.dispatch({ changes: { from: 0, insert: 'input before late old clear ' } });
        return { buffer: t.buffer('md'), focus: editor.view.hasFocus, connected: editor.view.dom.isConnected };
      });
      await page.evaluate(() => window.releaseOldRemoveClear());
      await page.waitForFunction(() => window.productTest.snapshot().pending === null);
      const afterOldClear = await page.evaluate(() => ({ calls: window.lateWorkspaceCalls, oldViewConnected: window.earlyRestoredView.dom.isConnected,
        sameView: window.productTest.app().editing.workspace.editor.view === window.earlyRestoredView,
        focused: window.productTest.app().editing.workspace.editor.view.hasFocus, buffer: window.productTest.buffer('md'), activeTag: document.activeElement.tagName }));
      assert.deepEqual(afterOldClear.buffer, restoredBeforeOldClear.buffer);
      return { safetyFailure: true, waiting, restoredBeforeOldClear, afterOldClear };
    }
    assert.deepEqual(waiting.buttons, ['重试恢复', '取消退出']);
    await page.evaluate(() => window.releaseOldRemoveClear()); await page.getByRole('button', { name: '重试恢复', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.exit-panel').hidden && window.productTest.app().editing.workspace.editor.documentId === 'md' && !window.productTest.snapshot().pending);
    const restored = await page.evaluate(() => {
      const t = window.productTest, view = t.app().editing.workspace.editor.view; window.finalRestoredView = view;
      const before = t.buffer('md'); view.focus(); view.dispatch({ changes: { from: 0, insert: 'new input after safe recovery ' } });
      return { before, after: t.buffer('md'), focused: view.hasFocus };
    });
    assert.deepEqual(restored.before, retainedDraft); assert.equal(restored.focused, true);
    await page.clock.runFor(10000);
    const stable = await page.evaluate(() => ({ buffer: window.productTest.buffer('md'), sameView: window.productTest.app().editing.workspace.editor.view === window.finalRestoredView,
      connected: window.finalRestoredView.dom.isConnected, focused: window.finalRestoredView.hasFocus, gate: window.closeReview }));
    assert.deepEqual(stable.buffer, restored.after); assert.equal(stable.sameView, true); assert.equal(stable.connected, true); assert.equal(stable.focused, true); assert.equal(stable.gate.allowed, false);
    assert.ok(stable.gate.calls.every(call => call.exit === false)); return { waiting, retainedDraft, restored, stable };
  },
};
for (const [browserName, type] of Object.entries({ chromium, webkit })) {
  const browser = await type.launch();
  try { for (const [name, run] of Object.entries(cases)) {
    if (selected && !name.includes(selected)) continue;
    const { page, errors } = await start(browser); const result = { browser: browserName, name, errors };
    try { result.detail = await run(page); assert.deepEqual(errors, []); result.status = result.detail.safetyFailure ? 'reproduced' : 'passed'; }
    catch (cause) { result.status = 'failed'; result.error = String(cause.stack ?? cause); }
    finally { results.push(result); console.log(browserName, name, result.status, result.error ?? ''); await page.close(); }
  } } finally { await browser.close(); }
}
const after = await fingerprint(), changed = scoped.filter(name => before[name] !== after[name]);
await writeFile(new URL(outputName, base), JSON.stringify({ executedAt: new Date().toISOString(), scope: 'PRODUCT-004 independent current product + transport control; scoped production hashes exclude concurrent formatter work; not actual native app/installed acceptance', before, after, changed, results }, null, 2) + '\n');
if (changed.length || results.some(result => result.status !== 'passed')) process.exitCode = 1;
