import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { activate, button, disk, emptySession, fixture, mdReady, oneVisibleReader, outlineItem, outlineOpen, register, scroll, settled, tops } from './native-helpers.mjs';

describe('Independent product shell / Markdown acceptance subcases', () => {
  let a, b, c;
  before(emptySession);
  it('N01 AC-02 AC-03 mixed registration, symlink identity and distinct same-name paths', async () => {
    const batch = await register(['MD-A', 'MD-ALIAS', 'DIRECTORY', 'UNSUPPORTED', 'MD-B', 'MD-C']);
    assert.equal(batch.successes.length, 4); assert.equal(batch.failures.length, 2);
    [a, , b, c] = batch.successes.map(item => item.document.id);
    assert.equal(batch.successes[1].document.id, a);
    assert.notEqual(a, b); await mdReady('Acceptance C');
    assert.equal((await browser.$$('.doc-row')).length, 3);
    const labels = await browser.$$('.doc-path').map(node => node.getText());
    assert.ok(labels.some(label => label.includes('/a')) && labels.some(label => label.includes('/b')));
    assert.equal(await browser.$('.doc-row.active').getAttribute('data-document-id'), c);
    assert.match(await browser.$('.notice').getText(), /2.*无法打开/);
    await oneVisibleReader();
  });
  it('N02 AC-21 pin order is stable on activate; repin appends; pinned background document closes', async () => {
    await browser.$(`[data-document-id="${a}"] .doc-action`).click();
    await browser.$(`[data-document-id="${b}"] .doc-action`).click();
    const pins = () => browser.$$('.pinned .doc-row').map(node => node.getAttribute('data-document-id'));
    assert.deepEqual(await pins(), [a, b]);
    await activate(a, 'Acceptance A'); assert.deepEqual(await pins(), [a, b]);
    await browser.$(`[data-document-id="${a}"] .doc-action`).click();
    await browser.waitUntil(async () => (await pins()).length === 1);
    await browser.$(`[data-document-id="${a}"] .doc-action`).click();
    await browser.waitUntil(async () => (await pins()).length === 2);
    assert.deepEqual(await pins(), [b, a]);
    await browser.$(`[data-document-id="${b}"] .close-document`).click(); await mdReady('Acceptance A');
    await disk(value => !value.documents.some(doc => doc.id === b));
    assert.equal(await browser.$('.doc-row.active').getAttribute('data-document-id'), a);
    b = (await register(['MD-B'])).successes[0].document.id; await mdReady('Acceptance B');
  });
  it('N03 AC-04 AC-06 independent real Markdown positions survive switching with source read-only', async () => {
    await activate(a, 'Acceptance A');
    await browser.$('.ff-md-controls input').click(); // synchronization off
    await scroll('source', 900); await scroll('preview', 1300); const savedA = await tops();
    const original = await browser.$('.ff-md-source pre').getText();
    await browser.$('.ff-md-source').click(); await browser.keys('x');
    assert.equal(await browser.$('.ff-md-source pre').getText(), original);
    assert.equal(await browser.execute(() => !!window.ACCEPTANCE_AUTHOR_SCRIPT), false);
    assert.equal((await browser.$$('.ff-md-preview script')).length, 0);
    await activate(b, 'Acceptance B'); await scroll('source', 1800);
    await activate(a, 'Acceptance A'); await settled();
    const restored = await tops();
    assert.ok(Math.abs(restored.source - savedA.source) <= 32, JSON.stringify({ savedA, restored }));
    assert.ok(Math.abs(restored.preview - savedA.preview) <= 32, JSON.stringify({ savedA, restored }));
    await oneVisibleReader();
  });
  it('N04 AC-10 AC-20 repeated heading navigation and collapsed visible ancestor survive a switch', async () => {
    await outlineOpen();
    const repeats = await browser.$$('.outline-item').filter(async node => (await node.getText()) === 'Repeat');
    assert.equal(repeats.length, 2);
    assert.notEqual(await repeats[0].getAttribute('data-outline-id'), await repeats[1].getAttribute('data-outline-id'));
    await repeats[1].click(); await settled();
    assert.ok((await tops()).source > 2000);
    await (await outlineItem('Child')).click(); await settled();
    const parent = await outlineItem('Parent');
    await browser.execute(node => node.focus(), parent); await browser.keys('ArrowLeft');
    await browser.waitUntil(async () => !(await browser.$$('.outline-item').map(node => node.getText())).includes('Child'));
    assert.equal(await (await outlineItem('Parent')).getAttribute('aria-current'), 'location');
    await activate(b, 'Acceptance B'); await activate(a, 'Acceptance A');
    assert.ok(!(await browser.$$('.outline-item').map(node => node.getText())).includes('Child'));
    // This proves in-session collapse persistence only. Disk persistence is not required by the session schema.
  });
  it('N05 AC-08 AC-09 AC-12 AC-34 synchronization, divider keyboard and narrow/wide product window', async () => {
    if (await browser.$('.ff-md-controls input').isSelected()) await browser.$('.ff-md-controls input').click();
    await scroll('source', 500); await scroll('preview', 2300);
    const before = await tops(); assert.equal(before.source, 500); assert.equal(before.preview, 2300);
    await browser.$('.ff-md-controls input').click(); await settled();
    const after = await tops(); assert.ok(Math.abs(after.preview - before.preview) <= 32); assert.ok(after.source !== before.source);
    const oldWidth = await browser.execute(() => document.querySelector('.ff-md-source').clientWidth);
    await browser.$('.ff-md-divider').click(); await browser.keys('ArrowRight'); await settled();
    assert.ok(await browser.execute(() => document.querySelector('.ff-md-source').clientWidth) > oldWidth);
    // Actual native window resizing via an existing production command, no browser viewport emulation.
    await invokeResize(800, 560); await outlineOpen(); await (await button('关闭大纲')).click();
    const narrow = await browser.execute(() => {
      const s = document.querySelector('.ff-md-source').getBoundingClientRect(), p = document.querySelector('.ff-md-preview').getBoundingClientRect();
      return { source: s.width, preview: p.width, sideBySide: s.right <= p.left, height: Math.min(s.height, p.height) };
    });
    assert.ok(narrow.source >= 250 && narrow.preview >= 250 && narrow.sideBySide && narrow.height > 100, JSON.stringify(narrow));
    await invokeResize(1180, 800); await settled(); await oneVisibleReader();
  });
  it('N06 AC-25 native changed file reloads; native read failure preserves the readable old body and retry', async () => {
    await activate(b, 'Acceptance B'); await scroll('source', 900);
    const file = fixture.files['MD-B'], original = await readFile(file);
    try {
      await writeFile(file, Buffer.concat([original, Buffer.from('\nReload acceptance sentinel\n')]));
      await (await button('重新加载')).click(); await mdReady('Reload acceptance sentinel');
      assert.ok((await tops()).source >= 700);
      await unlink(file); await (await button('重新加载')).click();
      await browser.waitUntil(() => browser.$('.document-error').isDisplayed(), { timeout: 20000 });
      assert.match(await browser.$('.ff-md-source pre').getText(), /Reload acceptance sentinel/);
      await writeFile(file, original); await (await button('重试')).click(); await mdReady('Acceptance B');
    } finally { await writeFile(file, original); }
  });
  it('N07 AC-33 AC-04 keyboard pin/close retains the window and last close returns to usable empty state', async () => {
    await activate(c, 'Acceptance C');
    await browser.keys(['Meta', 'Shift', 'p']);
    await browser.waitUntil(async () => await browser.$(`[data-document-id="${c}"] .doc-action`).getAttribute('aria-pressed') === 'true');
    await browser.keys(['Meta', 'w']);
    await browser.waitUntil(async () => !(await browser.$(`[data-document-id="${c}"]`).isExisting()));
    assert.equal(await browser.$('.app-shell').isExisting(), true);
    await emptySession();
    assert.equal(await browser.$('.empty-state').isDisplayed(), true);
    assert.equal(await browser.execute(() => document.activeElement?.textContent), '打开文件');
  });
});
async function invokeResize(width, height) {
  const { invoke } = await import('./native-helpers.mjs');
  await invoke('restore_window_size', { width, height });
  await browser.waitUntil(() => browser.execute((w, h) => {
    const availableW = Math.min(w, screen.availWidth), availableH = Math.min(h, screen.availHeight);
    // Native work-area/titlebar clamping is recorded, not confused with browser emulation.
    return innerWidth >= availableW - 2 && innerWidth <= availableW + 2 && innerHeight >= availableH - 64 && innerHeight <= availableH + 2;
  }, width, height), { timeout: 10000 });
}
