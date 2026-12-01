import assert from 'node:assert/strict';
import path from 'node:path';
import { activate, disk, emptySession, oneVisibleReader, outlineItem, outlineOpen, register, results, setControl } from './native-helpers.mjs';

describe('Independent product PDF / HTML adaptation subcases (run after M6 delivery)', () => {
  before(emptySession);
  it('N08 AC-13 AC-15 AC-04 real PDF controls, bookmarks, bounded canvases and cross-format position', async () => {
    const batch = await register(['MD-A', 'PDF-A']); const [md, pdf] = batch.successes.map(item => item.document.id);
    await browser.waitUntil(() => browser.$('[data-page="1"][data-state="ready"] canvas').isExisting(), { timeout: 30000 });
    const input = await browser.$('[aria-label="PDF 页码"]');
    await setControl('[aria-label="PDF 页码"]', '0', 'input', 'Enter');
    assert.equal(await input.getValue(), '1'); assert.match(await browser.$('.ff-pdf-status').getText(), /整数/);
    await setControl('[aria-label="PDF 页码"]', '150', 'input', 'Enter');
    await browser.waitUntil(() => browser.$('[data-page="150"][data-state="ready"]').isExisting(), { timeout: 30000 });
    for (const zoom of ['0.5', '2', 'fit-width']) {
      await setControl('[aria-label="PDF 缩放"]', zoom);
      await browser.waitUntil(async () => await input.getValue() === '150' && await browser.$('[data-page="150"][data-state="ready"] canvas').isExisting());
    }
    const canvasPages = await browser.execute(() => [...document.querySelectorAll('.ff-pdf-page canvas')].map(canvas => Number(canvas.closest('[data-page]').dataset.page)));
    assert.ok(canvasPages.length > 0 && canvasPages.every(page => page >= 148 && page <= 153), JSON.stringify(canvasPages));
    await outlineOpen(); const bad = await outlineItem('Broken bookmark'); await bad.click();
    assert.equal(await input.getValue(), '150');
    await activate(md, 'Acceptance A'); await activate(pdf);
    await browser.waitUntil(async () => await browser.$('[aria-label="PDF 页码"]').getValue() === '150');
    await (await outlineItem('Start')).click();
    await browser.waitUntil(async () => await browser.$('[aria-label="PDF 页码"]').getValue() === '1');
    await browser.$('[aria-label="跳转到第 150 页"]').click();
    await browser.waitUntil(async () => await browser.$('[aria-label="PDF 页码"]').getValue() === '150');
    await oneVisibleReader();
    await browser.saveScreenshot(path.join(results, 'N08-pdf.png'));
    // OS text-copy and system external-browser effects remain separate manual subcases.
  });
  it('N09 AC-14 AC-37 scanned/no-outline PDF and malformed/encrypted/page-limit errors remain recoverable', async () => {
    await register(['PDF-SCAN']);
    await browser.waitUntil(() => browser.$('[data-page="1"][data-state="ready"] canvas').isExisting(), { timeout: 30000 });
    await outlineOpen(); assert.match(await browser.$('.outline-empty').getText(), /未提供大纲/);
    for (const sample of ['PDF-DAMAGED', 'PDF-ENCRYPTED', 'PDF-PAGES-LIMIT']) {
      const batch = await register([sample]); const id = batch.successes[0].document.id;
      await browser.waitUntil(() => browser.$('.document-error').isDisplayed(), { timeout: 40000 });
      assert.equal(await browser.$('.doc-row.active').getAttribute('data-document-id'), id);
      assert.equal(await browser.$('.document-error').$('button=重新选择文件').isExisting(), true);
      await browser.$('.doc-row.active .close-document').click();
      await register(['PDF-PLAIN']);
      await browser.waitUntil(() => browser.$('[data-page="1"][data-state="ready"] canvas').isExisting(), { timeout: 30000 });
    }
  });
  it('N10 AC-16 AC-18 AC-20 AC-04 product HTML mounts opaque frame and real outline position survives format switching', async () => {
    const batch = await register(['MD-A', 'HTML-A']); const [md, html] = batch.successes.map(item => item.document.id);
    await browser.waitUntil(() => browser.$('iframe.html-reader').isDisplayed(), { timeout: 30000 });
    assert.equal(await browser.$('iframe.html-reader').getAttribute('sandbox'), 'allow-scripts');
    await outlineOpen(); await (await outlineItem('End HTML')).click();
    const saved = await disk(value => !!value.documents.find(doc => doc.id === html)?.viewState.anchor.id);
    const state = saved.documents.find(doc => doc.id === html).viewState;
    const currentHeading = await browser.$('.outline-item[aria-current="location"]').getAttribute('data-outline-id');
    assert.ok(currentHeading, 'The viewport upper-edge section must be highlighted');
    await activate(md, 'Acceptance A'); await activate(html);
    await browser.waitUntil(() => browser.$('iframe.html-reader').isDisplayed(), { timeout: 30000 });
    const restored = await disk(value => value.documents.find(doc => doc.id === html)?.viewState.anchor.id === state.anchor.id);
    assert.deepEqual(restored.documents.find(doc => doc.id === html).viewState.anchor, state.anchor);
    // At the document bottom End HTML is visible below the viewport's upper
    // edge. The independently checked HTML-A geometry is bottom-clamped; the
    // current section remains the earlier Repeat, as required by the spec.
    await browser.waitUntil(async () => await browser.$('.outline-item[aria-current="location"]').getAttribute('data-outline-id') === currentHeading);
    await oneVisibleReader(); await browser.saveScreenshot(path.join(results, 'N10-html.png'));
    // Parent cannot inspect an opaque document. CSS/font pixels, frame scroll and
    // anchor offset require target WebView evidence, not inspecting srcdoc strings.
  });
});
