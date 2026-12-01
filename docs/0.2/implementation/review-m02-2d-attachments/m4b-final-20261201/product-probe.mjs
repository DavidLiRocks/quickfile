import { chromium, webkit } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const base = new URL('./', import.meta.url);
const url = 'http://127.0.0.1:1496/docs/0.2/implementation/review-m02-2d-attachments/m4b-final-20261201/fixture.html';
const results = [];
async function start(browser) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
  page.setDefaultTimeout(8000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(url); await page.waitForFunction(() => window.productTest);
  await page.evaluate(() => window.productTest.open(['other', 'md']));
  await page.waitForFunction(() => !window.productTest.snapshot().pending);
  await page.evaluate(() => window.productTest.app().flush());
  return { page, errors };
}
async function gate(page, { holdTrue = false, loseFalse = false } = {}) {
  await page.evaluate(options => {
    const t = window.productTest;
    window.review = { pending: 'review-close-A', canceled: [], allowed: false, calls: [], held: [], falseReplies: [], loseFalse: options.loseFalse };
    t.transport().client.finishClose = (id, exit) => {
      const r = window.review; r.calls.push({ id, exit });
      const execute = () => {
        if (r.canceled.includes(id)) { if (exit) throw 'TOKEN_EXPIRED'; return; }
        if (r.pending !== id) throw 'TOKEN_EXPIRED';
        r.pending = null;
        if (exit) r.allowed = true; else r.canceled.push(id);
      };
      if (exit && options.holdTrue) return new Promise((resolve, reject) => r.held.push(() => { try { execute(); resolve(); } catch (cause) { r.lateTrueError = String(cause); reject(cause); } }));
      try {
        execute();
        if (!exit && r.loseFalse) { r.loseFalse = false; return new Promise((resolve, reject) => r.falseReplies.push({ resolve, reject })); }
        return Promise.resolve();
      } catch (cause) { return Promise.reject(cause); }
    };
  }, { holdTrue, loseFalse });
}
const cases = {
  async '001-dirty-multiple-native-owners' (page) {
    const before = await page.evaluate(() => { const t = window.productTest; t.app().editing.session.buffers.apply('md', { changes: { from: 0, insert: 'independent draft ' } }); return t.buffer('md'); });
    await page.evaluate(() => window.productTest.systemRepeats('md', 3));
    await page.waitForFunction(() => window.productTest.queue() === 0);
    const after = await page.evaluate(() => { const t = window.productTest; return { buffer: t.buffer('md'), owner: t.snapshot().documents.find(d => d.id === 'md').registrationId, native: t.nativeOwners().find(d => d.id === 'md').registrationId, counts: t.counts() }; });
    assert.deepEqual(after.buffer, before); assert.equal(after.owner, after.native); assert.equal(after.counts.transfers, 1);
    return { before, after };
  },
  async '001-new-registration-during-owner-transfer' (page) {
    const before = await page.evaluate(() => {
      const t = window.productTest; t.app().editing.session.buffers.apply('md', { changes: { from: 0, insert: 'race draft ' } });
      const original = t.transport().textClient.transferBaseline;
      let first = true;
      t.transport().textClient.transferBaseline = async (...args) => {
        if (first) { first = false; window.ownerTransferEntered = true; await new Promise(resolve => { window.releaseOwnerTransfer = resolve; }); }
        return original(...args);
      };
      t.systemRepeats('md', 2); return t.buffer('md');
    });
    await page.waitForFunction(() => window.ownerTransferEntered);
    await page.evaluate(() => { window.productTest.systemRepeats('md', 1); window.releaseOwnerTransfer(); });
    await page.waitForFunction(() => window.productTest.queue() === 0);
    const after = await page.evaluate(() => { const t = window.productTest; return { buffer: t.buffer('md'), owner: t.snapshot().documents.find(d => d.id === 'md').registrationId, native: t.nativeOwners().find(d => d.id === 'md').registrationId }; });
    assert.deepEqual(after.buffer, before); assert.equal(after.owner, after.native); return { before, after };
  },
  async '002-cancel-ack-lost-timeout-then-idempotent-retry' (page) {
    await gate(page, { loseFalse: true }); await page.clock.install();
    const before = await page.evaluate(() => { const t = window.productTest; t.app().editing.session.buffers.apply('md', { changes: { from: 0, insert: 'cancel draft ' } }); void t.app().requestClose('review-close-A'); return t.buffer('md'); });
    await page.locator('dialog[open]').getByRole('button', { name: '取消', exact: true }).click();
    await page.waitForFunction(() => window.review.canceled.length === 1);
    await page.clock.runFor(6100);
    await page.getByRole('button', { name: '取消退出', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.exit-panel').hidden);
    const after = await page.evaluate(() => ({ buffer: window.productTest.buffer('md'), frozen: window.productTest.app().editing.session.buffers.mutationsFrozen, native: { ...window.review, falseReplies: undefined } }));
    assert.deepEqual(after.buffer, before); assert.equal(after.frozen, false); assert.equal(after.native.allowed, false);
    assert.deepEqual(after.native.calls, [{ id: 'review-close-A', exit: false }, { id: 'review-close-A', exit: false }]);
    // Finish the old rejected invocation after recovery: it must not reopen UI.
    await page.evaluate(() => window.review.falseReplies[0].reject(new Error('late old lost ACK')));
    await page.clock.runFor(6100); assert.equal(await page.locator('.exit-panel').isHidden(), true);
    return { before, after };
  },
  async '002-new-gate-fences-late-old-cancel-ack' (page) {
    await gate(page, { loseFalse: true });
    await page.evaluate(() => { const t = window.productTest; t.app().editing.session.buffers.apply('md', { changes: { from: 0, insert: 'epoch draft ' } }); void t.app().requestClose('review-close-A'); });
    await page.locator('dialog[open]').getByRole('button', { name: '取消', exact: true }).click();
    await page.waitForFunction(() => window.review.canceled.length === 1);
    await page.evaluate(() => { window.review.pending = 'review-close-B'; void window.productTest.app().requestClose('review-close-B'); window.review.falseReplies[0].resolve(); });
    const intermediate = await page.evaluate(() => ({ frozen: window.productTest.app().editing.session.buffers.mutationsFrozen, hidden: document.querySelector('.exit-panel').hidden, pending: window.review.pending }));
    assert.equal(intermediate.frozen, true); assert.equal(intermediate.hidden, false); assert.equal(intermediate.pending, 'review-close-B');
    await page.getByRole('button', { name: '取消退出', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.exit-panel').hidden);
    const after = await page.evaluate(() => ({ frozen: window.productTest.app().editing.session.buffers.mutationsFrozen, text: window.productTest.buffer('md').text, canceled: window.review.canceled }));
    assert.equal(after.frozen, false); assert.match(after.text, /epoch draft/); assert.deepEqual(after.canceled, ['review-close-A', 'review-close-B']); return { intermediate, after };
  },
  async '003-unexecuted-true-deadline-cancel-and-late-true' (page) {
    await gate(page, { holdTrue: true }); await page.clock.install();
    await page.evaluate(() => { void window.productTest.app().requestClose('review-close-A'); });
    await page.waitForFunction(() => window.review.held.length === 1);
    await page.clock.runFor(6100);
    await page.getByRole('button', { name: '重试关闭', exact: true }).waitFor();
    const bounded = await page.evaluate(() => ({ frozen: window.productTest.app().editing.session.buffers.mutationsFrozen, native: { ...window.review, held: window.review.held.length } }));
    assert.equal(bounded.frozen, true); assert.equal(bounded.native.allowed, false);
    await page.getByRole('button', { name: '取消退出', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.exit-panel').hidden && window.productTest.app().editing.workspace.editor.documentId === 'md');
    await page.evaluate(() => window.review.held.splice(0).forEach(execute => execute()));
    const after = await page.evaluate(() => ({ frozen: window.productTest.app().editing.session.buffers.mutationsFrozen, native: { ...window.review, held: window.review.held.length }, buffer: window.productTest.buffer('md') }));
    assert.equal(after.frozen, false); assert.equal(after.native.allowed, false); assert.equal(after.native.lateTrueError, 'TOKEN_EXPIRED');
    return { bounded, after };
  },
  async '003-post-lifecycle-baseline-release-no-reply' (page) {
    await gate(page); await page.clock.install();
    await page.evaluate(() => {
      const t = window.productTest;
      t.transport().textClient.releaseBaseline = () => { window.cleanupEntered = true; return new Promise(resolve => { window.releaseCleanup = resolve; }); };
      void t.app().requestClose('review-close-A');
    });
    await page.waitForFunction(() => window.cleanupEntered);
    await page.clock.runFor(60000);
    const observation = await page.evaluate(() => ({ native: { pending: window.review.pending, allowed: window.review.allowed, calls: window.review.calls },
      buffers: window.productTest.app().editing.session.buffers.list(), frozen: window.productTest.app().editing.session.buffers.mutationsFrozen,
      editor: window.productTest.app().editing.workspace.editor.documentId ?? null, exitHidden: document.querySelector('.exit-panel').hidden,
      text: document.querySelector('.exit-panel').textContent, buttons: [...document.querySelectorAll('.exit-panel button')].map(button => button.textContent) }));
    assert.equal(observation.native.allowed, false); assert.equal(observation.native.pending, 'review-close-A');
    assert.equal(observation.exitHidden, false); assert.equal(observation.frozen, true); assert.deepEqual(observation.buffers, []);
    // Regression probe records the observed result; no timeout is labeled a pass.
    const reproduced = observation.buttons.length === 0 && observation.native.calls.length === 0;
    return { observation, reproduced, finding: reproduced ? 'post-lifecycle native baseline cleanup is unbounded before finish_close timeout starts' : null };
  },
};
try {
  for (const [name, type] of Object.entries({ chromium, webkit })) {
    const browser = await type.launch();
    try {
      for (const [caseName, execute] of Object.entries(cases)) {
        const { page, errors } = await start(browser); const result = { browser: name, case: caseName, errors };
        try { result.detail = await execute(page); result.status = result.detail.reproduced ? 'reproduced' : 'passed'; assert.deepEqual(errors, []); }
        catch (cause) { result.status = 'probe-error'; result.error = String(cause.stack ?? cause); }
        finally { results.push(result); console.log(name, caseName, result.status, result.error ?? ''); await page.close(); }
      }
    } finally { await browser.close(); }
  }
} finally {
  const before = JSON.parse(await readFile(new URL('before.json', base))), after = {};
  for (const file of Object.keys(before)) after[file] = createHash('sha256').update(await readFile(new URL('../../../../../' + file, base))).digest('hex');
  const changed = Object.keys(before).filter(file => after[file] !== before[file]);
  await writeFile(new URL('product-result.json', base), JSON.stringify({ executedAt: new Date().toISOString(), scope: 'independent real product modules; controlled native transport; not installed release', before, after, changed, results }, null, 2) + '\n');
}
if (results.some(result => result.status === 'probe-error')) process.exitCode = 1;
