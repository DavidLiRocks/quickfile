import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
export const fixture = JSON.parse(await readFile(process.env.QUICKFILE_ACCEPTANCE_MANIFEST, 'utf8'));
export const results = process.env.QUICKFILE_ACCEPTANCE_RESULTS;
export const sessionFile = path.join(homedir(), 'Library/Application Support/dev.quickfile.acceptance/session-v1.json');
export async function invoke(command, args = {}) {
  const response = await browser.executeAsync((command, args, done) => {
    window.__TAURI_INTERNALS__.invoke(command, args).then(value => done({ value }), reason => done({ failure: JSON.stringify(reason) }));
  }, command, args);
  if (response.failure) throw new Error(response.failure);
  return response.value;
}
export async function initialized() {
  await browser.waitUntil(() => browser.execute(() => !!document.querySelector('.sidebar [role=searchbox]:not(:disabled)')), { timeout: 20000 });
}
export async function emptySession() {
  await initialized();
  while (await browser.$('.doc-row').isExisting()) {
    const count = (await browser.$$('.doc-row')).length;
    await browser.$('.doc-row .close-document').click();
    await browser.waitUntil(async () => (await browser.$$('.doc-row')).length === count - 1);
  }
}
export async function register(ids) {
  return invoke('native_test_register', { paths: ids.map(id => fixture.files[id] ?? id) });
}
export async function mdReady(title) {
  await browser.waitUntil(() => browser.execute(title => {
    return document.querySelector('.qf-md-source pre')?.textContent.includes(title)
      && document.querySelector('.load-status')?.hidden && document.querySelector('.document-error')?.hidden;
  }, title), { timeout: 20000, timeoutMsg: `Product Markdown not ready: ${title}` });
}
export async function activate(id, title) {
  await browser.$(`[data-document-id="${id}"] .doc-activate`).click();
  if (title) await mdReady(title);
}
export async function button(label) { return browser.$(`button=${label}`); }
export async function outlineOpen() {
  const control = await button('大纲');
  if (await control.getAttribute('aria-expanded') !== 'true') await control.click();
}
export async function outlineItem(label) {
  const nodes = await browser.$$('.outline-item');
  for (const node of nodes) if ((await node.getText()).replace(/^[▸▾]\s*/, '') === label) return node;
  throw new Error(`Product outline item missing: ${label}`);
}
export async function settled() {
  // Wait on observable geometry, then an animation-frame boundary. This is not a latency measurement.
  let previous = '', same = 0;
  await browser.waitUntil(async () => {
    const value = JSON.stringify(await browser.execute(() => [...document.querySelectorAll('.qf-md-source,.qf-md-preview')]
      .map(node => [node.scrollTop, node.clientWidth, node.scrollHeight])));
    same = value === previous ? same + 1 : 0; previous = value; return same >= 3;
  }, { timeout: 10000, interval: 50 });
}
export async function tops() { return browser.execute(() => ({ source: document.querySelector('.qf-md-source').scrollTop, preview: document.querySelector('.qf-md-preview').scrollTop })); }
export async function scroll(pane, top) {
  // Direct scrollTop is an explicit scroll-position probe, not proof of OS wheel/trackpad support.
  await browser.execute((pane, top) => {
    const node = document.querySelector(`.qf-md-${pane}`);
    node.dispatchEvent(new Event('pointerdown', { bubbles: true })); node.scrollTop = top; node.dispatchEvent(new Event('scroll'));
  }, pane, top);
  await settled();
}
export async function disk(predicate) {
  let snapshot;
  await browser.waitUntil(async () => {
    try { snapshot = JSON.parse(await readFile(sessionFile, 'utf8')); return predicate(snapshot); } catch { return false; }
  }, { timeout: 15000, interval: 100 });
  return snapshot;
}
export async function oneVisibleReader() {
  const count = await browser.execute(() => [...document.querySelectorAll('.renderer-mount .qf-md,.renderer-mount .qf-pdf,.renderer-mount iframe.html-reader')]
    .filter(node => node.getClientRects().length && !node.closest('[inert]')).length);
  assert.equal(count, 1, 'Exactly one visible committed product reader');
}
export async function setControl(selector, value, event = 'change', key = null) {
  // Embedded driver keys are synthesized: explicitly set the public control and
  // dispatch its normal DOM event. This never claims an OS-trusted input action.
  await browser.execute((selector, value, event, key) => {
    const control = document.querySelector(selector); if (!control) throw new Error(`Missing control ${selector}`);
    control.value = String(value); control.dispatchEvent(new Event(event, { bubbles: true }));
    if (key) control.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  }, selector, value, event, key);
}
export async function normalExit() {
  await invoke('native_test_request_close');
  const deadline = Date.now() + 15000, port = process.env.QUICKFILE_ACCEPTANCE_PORT ?? '4457';
  while (Date.now() < deadline) {
    try { await fetch(`http://127.0.0.1:${port}/status`); }
    catch { browser.sessionId = undefined; return; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Normal close gate did not terminate the dedicated app');
}
