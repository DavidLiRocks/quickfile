import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { activate, disk, emptySession, fixture, initialized, invoke, mdReady, results, scroll, tops, outlineOpen, outlineItem, setControl, normalExit } from './native-helpers.mjs';

const restore = process.env.QUICKFILE_ACCEPTANCE_PHASE === 'session-restore';
const expectedFile = path.join(results, 'session-expected.json');
const layoutPreferences = layout => Object.fromEntries(Object.entries(layout).filter(([key]) => key !== 'windowWidth' && key !== 'windowHeight'));
const sameFrame = (a, b) => ['x', 'y', 'width', 'height'].every(field => Math.abs(a[field] - b[field]) <= 1);
describe(`Independent 20-document product session (${restore ? 'restore' : 'create'})`, () => {
  it('N11 AC-22 20 mixed references retain pins, layout and three-format positions across normal exit/restart', async () => {
    await writeFile(path.join(results, `window-geometry-${process.env.QUICKFILE_ACCEPTANCE_RUN_ID}.json`), JSON.stringify({
      at: new Date().toISOString(), phase: process.env.QUICKFILE_ACCEPTANCE_PHASE,
      driverWindowRect: await browser.getWindowRect(),
      css: await browser.execute(() => ({ innerWidth, innerHeight, outerWidth, outerHeight, devicePixelRatio,
        screen: { width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight } })),
    }, null, 2));
    if (!restore) {
      await emptySession();
      // Exercise size and a separate move before normal exit.
      await invoke('restore_window_size', { width: 1180, height: 704, fitScreen: false });
      await browser.waitUntil(() => browser.execute(() => innerWidth === 1180 && innerHeight > 650));
      const resized = await browser.getWindowRect();
      const moved = { ...resized, x: resized.x + 24, y: resized.y + 16 };
      await browser.setWindowRect(moved.x, moved.y, moved.width, moved.height);
      await browser.waitUntil(async () => sameFrame(await browser.getWindowRect(), moved));
      const batch = await invoke('native_test_register', { paths: fixture.mixed }); assert.equal(batch.successes.length, 20);
      const ids = batch.successes.map(item => item.document.id);
      const active = ids[18], pdf = ids[1], html = ids[2];
      await activate(pdf);
      await browser.waitUntil(() => browser.$('[data-page="1"][data-state="ready"] canvas').isExisting(), { timeout: 30000 });
      await setControl('[aria-label="PDF 页码"]', '2', 'input', 'Enter');
      await setControl('[aria-label="PDF 缩放"]', '1.5');
      await browser.waitUntil(() => browser.$('[data-page="2"][data-state="ready"] canvas').isExisting(), { timeout: 30000 });
      await disk(value => value.documents.find(doc => doc.id === pdf)?.viewState.page === 2 && value.documents.find(doc => doc.id === pdf)?.viewState.zoom.value === 1.5);
      await activate(html);
      await browser.waitUntil(() => browser.$('iframe.html-reader').isDisplayed(), { timeout: 20000 });
      await outlineOpen(); await (await outlineItem('MIX-03 End')).click();
      await browser.waitUntil(async () => await (await outlineItem('MIX-03 End')).getAttribute('aria-current') === 'location');
      await activate(active, 'MIX-19');
      await browser.$(`[data-document-id="${ids[0]}"] .doc-action`).click();
      await browser.$(`[data-document-id="${ids[5]}"] .doc-action`).click();
      await scroll('source', 900); const position = await tops();
      const snapshot = await disk(value => value.documents.length === 20 && value.activeDocumentId === active && value.documents.filter(doc => doc.pinnedAt !== null).length === 2 && value.documents.find(doc => doc.id === active)?.viewState.sourceLine > 0);
      await writeFile(expectedFile, JSON.stringify({ snapshot, position, pdf, html, windowFrame: await browser.getWindowRect() }, null, 2));
      await normalExit();
    } else {
      const expected = JSON.parse(await readFile(expectedFile, 'utf8')); await initialized(); await mdReady('MIX-19');
      assert.equal((await browser.$$('.doc-row')).length, 20);
      assert.equal(await browser.$('.doc-row.active').getAttribute('data-document-id'), expected.snapshot.activeDocumentId);
      assert.deepEqual(await browser.$$('.pinned .doc-row').map(node => node.getAttribute('data-document-id')),
        expected.snapshot.documents.filter(doc => doc.pinnedAt !== null).sort((a, b) => a.pinOrder - b.pinOrder).map(doc => doc.id));
      const position = await tops(); assert.ok(Math.abs(position.source - expected.position.source) <= 32);
      const actual = await disk(value => value.documents.length === 20);
      assert.deepEqual(layoutPreferences(actual.layout), layoutPreferences(expected.snapshot.layout));
      assert.ok(sameFrame(await browser.getWindowRect(), expected.windowFrame), 'Startup must restore the last window size and position');
      assert.equal((await browser.$$('.qf-pdf,iframe.html-reader')).length, 0, 'Background PDF/HTML body must not be mounted after restoring active Markdown');
      await activate(expected.pdf);
      await browser.waitUntil(() => browser.$('[data-page="2"][data-state="ready"] canvas').isExisting(), { timeout: 30000 });
      assert.equal(await browser.$('[aria-label="PDF 页码"]').getValue(), '2');
      assert.equal(await browser.$('[aria-label="PDF 缩放"]').getValue(), '1.5');
      await activate(expected.html); await outlineOpen();
      await browser.waitUntil(async () => await (await outlineItem('MIX-03 End')).getAttribute('aria-current') === 'location');
      await activate(expected.pdf);
      await browser.waitUntil(() => browser.$('[data-page="2"][data-state="ready"] canvas').isExisting(), { timeout: 30000 });
      assert.equal(await browser.$('[aria-label="PDF 页码"]').getValue(), '2', 'Restored PDF must survive leaving/saving and returning');
      await disk(value => value.documents.find(doc => doc.id === expected.pdf)?.viewState.page === 2);
      await activate(expected.snapshot.activeDocumentId, 'MIX-19');
      // The inspection above opens the outline. Restore those public layout
      // preferences before normal exit, so a second restore compares the same
      // saved scenario rather than this test's own inspection side effects.
      const layout = expected.snapshot.layout;
      const sidebar = await browser.$('.toolbar-start button[aria-expanded]');
      if (await sidebar.getAttribute('aria-expanded') !== String(layout.sidebarVisible)) await sidebar.click();
      // At minimum width a sidebar click may dismiss the overlay outline, so
      // restore the outline last through its own public toolbar control.
      const outline = await browser.$('.toolbar-end').$('button=大纲');
      if (await outline.getAttribute('aria-expanded') !== String(layout.outlineVisible)) await outline.click();
      assert.equal(await outline.getAttribute('aria-expanded'), String(layout.outlineVisible));
      assert.equal(await sidebar.getAttribute('aria-expanded'), String(layout.sidebarVisible));
      const beforeExit = await disk(value => value.activeDocumentId === expected.snapshot.activeDocumentId
        && value.layout.sidebarVisible === layout.sidebarVisible && value.layout.outlineVisible === layout.outlineVisible);
      assert.deepEqual(layoutPreferences(beforeExit.layout), layoutPreferences(layout), 'Inspection must restore reading layout preferences before exit');
      await normalExit();
    }
  });
});
