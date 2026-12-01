import assert from 'node:assert/strict';
import { emptySession, invoke, mdReady, register } from './native-helpers.mjs';
describe('Actual product capacity and resource recovery', () => {
  before(emptySession);
  it('N16 AC-28 AC-29 native root-contained path succeeds; controlled escape/symlink/encoded requests fail natively', async () => {
    const batch = await register(['MD-RESOURCES']); await mdReady('Resource boundary');
    const id = batch.successes[0].document.id, lease = await invoke('begin_document_read', { documentId: id, generation: 1 });
    try {
      const good = await invoke('resolve_resource', { readToken: lease.readToken, relativeUrl: 'assets/a/../good.png', baseResourceId: null });
      assert.ok(good.resourceToken && good.mime === 'image/png');
      for (const relativeUrl of ['../outside.png', '%2e%2e/outside.png', 'escape.png']) {
        await assert.rejects(invoke('resolve_resource', { readToken: lease.readToken, relativeUrl, baseResourceId: null }), undefined, relativeUrl);
      }
      await assert.rejects(invoke('resolve_resource', { readToken: 'forged-read-reference', relativeUrl: 'assets/good.png', baseResourceId: null }));
    } finally { await invoke('end_document_read', { readToken: lease.readToken }); }
    await browser.waitUntil(() => browser.execute(() => {
      const image = document.querySelector('.ff-md-preview img'); return image?.complete && image.naturalWidth === 8;
    }), { timeout: 15000 });
    assert.match(await browser.$('.ff-md-preview').getText(), /Readable body remains/);
    const loaded = await browser.execute(() => [...document.querySelectorAll('.ff-md-preview img')].filter(image => image.src && image.naturalWidth > 0).length);
    assert.equal(loaded, 1, 'Only the root-contained resource decodes; failure placeholders remain local');
  });
  it('N17 AC-02 AC-11 AC-37 invalid encoding/over-lines retain actionable entries; over-size registration reports failure', async () => {
    for (const sample of ['MD-INVALID', 'MD-OVER-LINES']) {
      const result = await register([sample]); assert.equal(result.successes.length, 1);
      await browser.waitUntil(() => browser.$('.document-error').isDisplayed(), { timeout: 45000 });
      assert.equal(await browser.$('.doc-row.active').getAttribute('data-document-id'), result.successes[0].document.id);
      assert.equal(await browser.$('.document-error').$('button=关闭文档').isExisting(), true);
      await browser.$('.doc-row.active .close-document').click();
    }
    const over = await register(['MD-OVER-BYTES']); assert.equal(over.successes.length, 0); assert.equal(over.failures.length, 1);
    await register(['MD-EMPTY']); await mdReady(''); assert.equal(await browser.$('.outline-empty').isExisting(), true);
    await register(['MD-PLAIN']); await mdReady('No heading');
    assert.ok(await browser.execute(() => document.querySelector('.ff-md-source').scrollWidth > document.querySelector('.ff-md-source').clientWidth));
  });
  it('N18 AC-37 exact byte/line capacities have determined results while close/switch still works', async () => {
    await register(['MD-MAX-LINES']); await mdReady('Line limit');
    assert.equal(await browser.execute(() => document.querySelector('.ff-md-source pre').textContent.split('\n').length), 50000);
    await register(['MD-MAX-BYTES-SAFE']); await mdReady('Safe byte limit');
    assert.equal(await browser.execute(() => new TextEncoder().encode(document.querySelector('.ff-md-source pre').textContent).length), 5 * 1024 * 1024);
    for (const sample of ['MD-MAX-BYTES','HTML-LAYOUT-LIMIT']) {
      await register([sample]);
      await browser.waitUntil(() => browser.$('.document-error').isDisplayed(), {timeout:15000});
      assert.match(await browser.$('.document-error').getText(), /排版|布局/);
      await browser.$('.doc-row.active .close-document').click();
      await register(['MD-A']); await mdReady('Acceptance A');
    }
    // Closing a real pending task is also exercised, without pretending that a fast task was definitely pending.
    const batch = await register(['MD-MAX-BYTES', 'MD-A']); assert.equal(batch.successes.length, 2); await mdReady('Acceptance A');
    await browser.$(`[data-document-id="${batch.successes[0].document.id}"] .close-document`).click(); await mdReady('Acceptance A');
  });
});
