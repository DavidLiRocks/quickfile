import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

const enable = 'Enable HTML Scripts', disable = 'Return to Static Preview';
const frame = (page: Page) => page.frameLocator('.rw-preview-root > div:not([inert]) iframe.html-reader');
const scriptFrame = (page: Page) => page.locator('iframe[src*="/__product-html/"]');
const htmlWorker = /\/html\.worker(?:\.ts|-[\w-]+\.js)(?:\?|$)/;
const toolbarAction = (page: Page, name: string) => page.getByRole('toolbar').getByRole('button', { name, exact: true });
const activeLeases = (page: Page) => page.evaluate(() => window.productTest.htmlPreviews.active());
const row = (page: Page, name: string) => page.getByRole('listitem').filter({ hasText: name });
const report = (title: string) => `<h1>${title}</h1>
  <button id="count" onclick="increment()">Static</button>
  <input aria-label="Filter report" oninput="document.getElementById('filter').textContent = this.value">
  <p id="filter"></p><div id="generated"></div>
  <script>
    const button = document.querySelector('#count');
    let count = 0;
    button.textContent = 'Count 0';
    function increment() { button.textContent = 'Count ' + ++count; }
    document.getElementById('generated').innerHTML =
      '<button onclick="this.textContent = &quot;Generated click worked&quot;">Generated control</button>';
  </script>`;

async function openReport(page: Page, withNotes = false) {
  await page.evaluate(withNotes => {
    const { reportId, notesId } = window.productTest.htmlPreviews;
    window.productTest.picker(withNotes ? [notesId, reportId] : [reportId]);
  }, withNotes);
  await page.keyboard.press('Meta+o');
}
async function runScripts(page: Page) {
  await toolbarAction(page, enable).click();
  await page.getByRole('dialog').getByRole('button', { name: enable, exact: true }).click();
}
async function expectStatic(page: Page, heading = 'Report') {
  await expect(frame(page).getByRole('heading', { name: heading, exact: true })).toBeVisible();
  await expect(frame(page).getByRole('button', { name: 'Static' })).toBeDisabled();
  await expect(scriptFrame(page)).toHaveCount(0);
  await expect.poll(() => activeLeases(page)).toBe(0);
  await expect(toolbarAction(page, enable)).toBeEnabled();
}
async function expectInteractive(page: Page) {
  await expect(frame(page).getByRole('button', { name: 'Count 0' })).toBeVisible();
  await frame(page).getByRole('button', { name: 'Count 0' }).click();
  await expect(frame(page).getByRole('button', { name: 'Count 1' })).toBeVisible();
  await expect.poll(() => activeLeases(page)).toBe(1);
}

test.beforeEach(async ({ page }) => {
  await page.route('**/__product-html/**', async route => {
    const url = new URL(route.request().url());
    const [, , id, name] = url.pathname.split('/');
    const htmlPage = await page.evaluate(id => window.productTest.htmlPreviews.page(id), id);
    if (!htmlPage) { await route.fulfill({ status: 404 }); return; }
    if (name === '__document__.html') {
      const events = htmlPage.interactive ? "; script-src-attr 'unsafe-inline'" : '';
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: htmlPage.html,
        headers: { 'content-security-policy': `default-src 'none'; script-src ${url.origin}/__product-html/; style-src 'unsafe-inline'${events}` } });
    } else if (name === '__qf_bridge.js') {
      await route.fulfill({ response: await route.fetch({ url: new URL('/runtime/html-product-bridge.js', url).href }) });
    } else {
      const index = /^__qf_inline_(\d+)\.js$/.exec(name);
      const source = index && htmlPage.inlineScripts[Number(index[1])];
      if (typeof source === 'string') await route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: source });
      else await route.fulfill({ status: 404 });
    }
  });
  await page.goto('/tests/product-editing/fixture.html?html-scripts&share=enabled');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(text => window.productTest.update(window.productTest.htmlPreviews.reportId, text), report('Report'));
});

test('Copy Plain Text reads the live scripted page and excludes script source', async ({ page }) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(value: string) { document.body.dataset.copied = value; },
    } });
  });
  await openReport(page);
  await expectInteractive(page);
  await toolbarAction(page, 'Copy').click();
  await page.getByRole('menuitem', { name: 'Copy Plain Text' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-copied', /Report\s+Count 1\s+Generated control\s*$/);
  await expect(frame(page).getByRole('button', { name: 'Count 1' })).toBeVisible();
});

test('document zoom from the main window keeps the focused scripted frame alive', async ({ page }) => {
  await openReport(page);
  await expectInteractive(page);
  const preview = scriptFrame(page);
  // AppKit delivers commands directly to the main window, even with iframe focus.
  await page.evaluate(() => window.productTest.command('zoom-in'));
  await expect(preview).toHaveCSS('transform', 'matrix(1.1, 0, 0, 1.1, 0, 0)');
  await frame(page).getByRole('button', { name: 'Count 1' }).click();
  await page.evaluate(() => window.productTest.command('zoom-reset'));
  await expect(page.locator('.rw-zoom')).toBeHidden();
  await expect(preview).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  await expect(frame(page).getByRole('button', { name: 'Count 2' })).toBeVisible();
  await expect.poll(() => activeLeases(page)).toBe(1);
});

test('The reader supports static and scripted HTML selections in the opaque frame', async ({ page }) => {
  await page.evaluate(() => window.productTest.update(window.productTest.htmlPreviews.reportId,
    '<p><span id="alternate">StaticSelection</span></p><p><span id="sample">Pending</span></p>' +
    '<button id="select">Select text</button><script>' +
    'const sample = document.querySelector("#sample"); sample.textContent = "ScriptedSelection";' +
    'document.querySelector("#select").onclick = () => getSelection().selectAllChildren(document.querySelector("#alternate"));</script>'));
  await openReport(page);

  for (const text of ['ScriptedSelection', 'StaticSelection']) {
    const sample = frame(page).getByText(text, { exact: true });
    await expect(sample).toBeVisible();
    await sample.dblclick();
    await expect.poll(() => sample.evaluate(element => element.ownerDocument.getSelection()?.toString())).toBe(text);
    const iframe = page.locator('.rw-preview-root > div:not([inert]) iframe.html-reader');
    expect(await iframe.evaluate((element: HTMLIFrameElement) => ({
      childReadable: element.contentDocument !== null,
      parentSelection: window.getSelection()?.toString(),
    }))).toEqual({ childReadable: false, parentSelection: '' });
    if (text === 'ScriptedSelection') {
      await frame(page).getByRole('button', { name: 'Select text' }).click();
      await expect.poll(() => sample.evaluate(element => element.ownerDocument.getSelection()?.toString())).toBe('StaticSelection');
      await toolbarAction(page, disable).click();
    }
  }
  await expect(scriptFrame(page)).toHaveCount(0);
  await expect(frame(page).getByText('Pending', { exact: true })).toBeVisible();
});

test('scripted slides keep notes, dialogs, keyboard controls and two-way outline navigation', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const source = `<style>.slide[aria-hidden=true]{display:none}</style>
    <main>
      <section class="slide" aria-hidden="false"><h1>First</h1><template>Note A</template></section>
      <section class="slide" aria-hidden="true"><h1>Second</h1><h2>Details</h2><template>Note B</template></section>
      <section class="slide" aria-hidden="true"><h1>Third</h1><template>Note C</template></section>
    </main>
    <select aria-label="Theme"><option>Auto</option><option>Light</option><option>Dark</option></select>
    <select aria-label="Page" id="pages"></select><button id="next">Next</button>
    <button id="notes">Notes</button><dialog><p></p><button>Close</button></dialog>
    <dialog id="duplicate" style="display:none">Hidden duplicate</dialog>
    <script>
      const slides = [...document.querySelectorAll('.slide')], picker = document.querySelector('#pages');
      const modal = document.querySelector('dialog');
      modal.querySelector('button').onclick = () => modal.close();
      slides.forEach((slide, i) => picker.add(new Option((i + 1) + ' · ' + slide.querySelector('h1').textContent, i)));
      function show(index) {
        picker.selectedIndex = index;
        slides.forEach((slide, i) => slide.setAttribute('aria-hidden', String(index !== i)));
        modal.querySelector('p').textContent = slides[index].querySelector('template').content.textContent;
      }
      picker.onchange = () => show(picker.selectedIndex);
      document.querySelector('#next').onclick = () => show((picker.selectedIndex + 1) % slides.length);
      const notes = document.querySelector('#notes');
      notes.addEventListener('click', () => modal.showModal());
      notes.addEventListener('click', () => document.querySelector('#duplicate').showModal());
      addEventListener('keydown', event => { if (event.key === 'ArrowRight') document.querySelector('#next').click(); });
      show(0);
    </script>`;
  await page.evaluate(text => window.productTest.update(window.productTest.htmlPreviews.reportId, text), source);
  await openReport(page);
  const preview = frame(page);
  const outline = (name: string) => page.locator('.floating-outline-list').getByRole('button', { name, exact: true });
  await expect(preview.getByRole('heading', { name: 'First' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(preview.getByRole('heading', { name: 'Second' })).toBeVisible();
  await page.evaluate(() => window.productTest.command('view-outline'));
  await expect(outline('Second')).toHaveAttribute('aria-current', 'location');
  await preview.getByRole('button', { name: 'Notes' }).click();
  await expect(preview.getByRole('dialog')).toContainText('Note B');
  await preview.getByRole('button', { name: 'Close' }).click();
  await expect(preview.getByRole('dialog')).toBeHidden();
  await preview.getByRole('button', { name: 'Next' }).click();
  await expect(outline('Third')).toHaveAttribute('aria-current', 'location');
  await outline('Details').click();
  await expect(preview.getByRole('heading', { name: 'Details' })).toBeVisible();
  const picker = preview.getByRole('combobox', { name: 'Page' });
  await expect(picker).toHaveValue('1');
  await expect(preview.getByRole('combobox', { name: 'Theme' })).toHaveValue('Auto');
  await expect(outline('Details')).toHaveAttribute('aria-current', 'location');
  await page.keyboard.press('ArrowRight');
  await expect(outline('Third')).toHaveAttribute('aria-current', 'location');
  await picker.selectOption('0');
  await expect(outline('First')).toHaveAttribute('aria-current', 'location');
  await outline('Second').focus();
  await page.keyboard.press('Enter');
  await expect(picker).toHaveValue('1');
  await expect(outline('Second')).toBeFocused();
  await page.locator('.fullscreen-toggle').click();
  await expect(scriptFrame(page)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(preview.getByRole('heading', { name: 'Third' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a cover title omitted from the outline still participates in slide navigation', async ({ page }) => {
  const source = `<title>Guide</title><style>.slide[aria-hidden=true]{display:none}</style>
    <section class="slide" aria-hidden="false"><h1>Guide</h1></section>
    <section class="slide" aria-hidden="true"><h2>Chapter</h2></section>
    <select aria-label="Page"><option>Guide</option><option>Chapter</option></select>
    <script>
      const pages = document.querySelector('select');
      pages.onchange = () => document.querySelectorAll('.slide').forEach((slide, index) =>
        slide.setAttribute('aria-hidden', String(index !== pages.selectedIndex)));
    </script>`;
  await page.evaluate(text => window.productTest.update(window.productTest.htmlPreviews.reportId, text), source);
  await openReport(page);
  await expect(frame(page).getByRole('heading', { name: 'Guide' })).toBeVisible();
  await page.evaluate(() => window.productTest.command('view-outline'));
  const rows = page.locator('.floating-outline-list .outline-item');
  await expect(rows).toHaveText(['Chapter']);
  await rows.click();
  await expect(frame(page).getByRole('heading', { name: 'Chapter' })).toBeVisible();
  await expect(rows).toHaveAttribute('aria-current', 'location');
});

test('local HTML runs authored and generated event attributes by default and can return to static', async ({ page }) => {
  await openReport(page);
  await expectInteractive(page);
  await frame(page).getByRole('textbox', { name: 'Filter report' }).fill('Filtered results');
  await expect(frame(page).getByText('Filtered results', { exact: true })).toBeVisible();
  await frame(page).getByRole('button', { name: 'Generated control' }).click();
  await expect(frame(page).getByRole('button', { name: 'Generated click worked' })).toBeVisible();
  await toolbarAction(page, disable).click();
  await expectStatic(page);
  await toolbarAction(page, enable).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('report.html');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expectStatic(page);
  await runScripts(page);
  await expectInteractive(page);
  await toolbarAction(page, disable).click();
  await expectStatic(page);
});

test('switching and closing revoke the old lease while new previews follow the session choice', async ({ page }) => {
  await openReport(page, true);
  await expectInteractive(page);
  await row(page, 'notes.md').locator('.doc-activate').click();
  await expect(page.locator('.rw-preview-root').getByRole('heading', { name: 'Other' })).toBeVisible();
  await expect.poll(() => activeLeases(page)).toBe(0);
  await row(page, 'report.html').locator('.doc-activate').click();
  await expectInteractive(page);
  await toolbarAction(page, disable).click();
  await row(page, 'notes.md').locator('.doc-activate').click();
  await row(page, 'report.html').locator('.doc-activate').click();
  await expectStatic(page);
  await runScripts(page);
  await expectInteractive(page);
  const reportRow = row(page, 'report.html');
  await reportRow.hover();
  await reportRow.locator('.close-document').click();
  await expect(reportRow).toHaveCount(0);
  await expect.poll(() => activeLeases(page)).toBe(0);
  await openReport(page);
  await expectInteractive(page);
  await page.evaluate(async text => {
    const { reportId } = window.productTest.htmlPreviews;
    sessionStorage.setItem('reading-entrypaths', JSON.stringify({ disk: { [reportId]: text } }));
    await window.productTest.app().flush();
  }, report('Report'));
  await page.reload();
  await expectInteractive(page);
});

test('switching HTML versions runs each report again, including after a static preview', async ({ page }) => {
  await openReport(page);
  await expectInteractive(page);
  await toolbarAction(page, 'Split view').click();
  const commits = () => page.evaluate(() => window.productTest.counts().commits);
  for (const [index, title] of ['Second', 'Report', 'Current'].entries()) {
    await page.locator('.rw-source .cm-content').press('ControlOrMeta+a');
    await page.keyboard.insertText(report(title));
    await page.keyboard.press('Meta+s');
    await expect.poll(commits).toBe(index + 1);
  }
  await expectStatic(page, 'Current');

  const select = async (name: RegExp, title: string) => {
    await page.getByRole('button', { name: 'Version history', exact: true }).click();
    await page.getByRole('dialog', { name: 'Version history' }).getByRole('button', { name }).click();
    await expect(frame(page).getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expectInteractive(page);
  };
  await select(/^Version .?2/, 'Second');
  await select(/^Version .?1/, 'Report');
  await toolbarAction(page, disable).click();
  await expectStatic(page);
  await select(/^Version .?3/, 'Report'); // Same bytes as version 1.
  await select(/^Version .?1/, 'Report');
  await select(/^Version .?2/, 'Second');
  await select(/^Current version$/, 'Current');
  await toolbarAction(page, 'Undo').click();
  await expectStatic(page, 'Second');
  expect(await commits()).toBe(3);
});

test('editing in split view immediately drops the running preview and Undo stays static', async ({ page }) => {
  await openReport(page);
  await toolbarAction(page, 'Split view').click();
  await expectInteractive(page);
  await page.locator('.rw-source .cm-content').click();
  await page.keyboard.insertText('edited');
  await expect(scriptFrame(page)).toHaveCount(0);
  await expect.poll(() => activeLeases(page)).toBe(0);
  await toolbarAction(page, 'Undo').click();
  await expectStatic(page);
});

test('native list search moves focus out of an HTML preview and respects modal focus', async ({ page }) => {
  await openReport(page);
  await expectInteractive(page);
  await frame(page).getByRole('textbox', { name: 'Filter report' }).focus();
  await expect(scriptFrame(page)).toBeFocused();
  const search = page.getByRole('searchbox', { name: 'Search files' });
  await page.evaluate(() => window.productTest.command('listSearch'));
  await expect(search).toBeFocused();
  await toolbarAction(page, disable).click();
  await expectStatic(page);
  await toolbarAction(page, enable).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.productTest.command('listSearch'));
  expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
});

test('reading-list search refreshes an adopted external edit without changing the selection', async ({ page }) => {
  await openReport(page, true);
  await expectInteractive(page);
  const reportId = await page.evaluate(() => window.productTest.htmlPreviews.reportId);
  const search = page.getByRole('searchbox', { name: 'Search files' });
  const status = page.locator('.list-search-status');
  await search.fill('EXTERNAL_MARKER');
  await expect(status).toHaveText('No matches');
  await page.evaluate(text => window.productTest.htmlPreviews.externalUpdate(text), report('EXTERNAL_MARKER'));
  await expect(status).toHaveText('Results (1)');
  await expect(row(page, 'report.html')).toHaveAttribute('data-document-id', reportId);
  expect(await page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toEqual(reportId);
  expect(await page.evaluate(() => window.productTest.searched().at(-1))).toEqual([reportId]);
});

test('watch replacement revokes running scripts and invalidates a pending confirmation', async ({ page }) => {
  await openReport(page);
  await expectInteractive(page);
  await page.evaluate(text => window.productTest.htmlPreviews.externalUpdate(text), report('External report'));
  await expectStatic(page, 'External report');
  await toolbarAction(page, enable).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.evaluate(text => window.productTest.htmlPreviews.externalUpdate(text), report('Second update'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectStatic(page, 'Second update');
});

test('a failed HTML worker shows one persistent error with a working reload action', async ({ page }) => {
  await page.route(htmlWorker, route => route.abort());
  await openReport(page);
  const status = page.locator('.rw-preview-status');
  await expect(status).toContainText('HTML could not be parsed');
  expect(await page.locator('.rw-feedback').isVisible()).toBe(false);
  const reload = status.getByRole('button', { name: 'Reload', exact: true });
  await expect(reload).toBeEnabled();
  await page.unroute(htmlWorker);
  await reload.click();
  await expect(frame(page).getByRole('heading', { name: 'Report' })).toBeVisible();
  await expect(status).toBeHidden();
  await expect(page.locator('.rw-feedback')).toBeHidden();
  const entry = await page.evaluate(() => window.productTest.snapshot().documents.find(d => d.id === window.productTest.htmlPreviews.reportId));
  expect(entry).toMatchObject({ status: 'ready', lastError: null });
  expect(await page.evaluate(() => window.productTest.app().editing!.diagnostics.list(window.productTest.htmlPreviews.reportId))).toHaveLength(0);
});

test('reloading a failed split preview retains the previous body and the unsaved draft', async ({ page }) => {
  await openReport(page);
  await expectInteractive(page);
  await toolbarAction(page, disable).click();
  await expectStatic(page);
  await toolbarAction(page, 'Split view').click();
  await page.route(htmlWorker, route => route.abort());
  const draft = '<h1>Unsaved report</h1>';
  await page.locator('.rw-source .cm-content').press('ControlOrMeta+a');
  await page.keyboard.insertText(draft);
  const status = page.locator('.rw-preview-status');
  await expect(status).toContainText('HTML could not be parsed');
  await expect(frame(page).getByRole('heading')).toHaveText('Report');
  const buffer = () => page.evaluate(() => window.productTest.buffer(window.productTest.htmlPreviews.reportId));
  const before = await buffer();
  expect(before.dirty).toBe(true);
  expect(before.text.trim()).toBe(draft);
  await page.unroute(htmlWorker);
  await status.getByRole('button', { name: 'Reload' }).press('Enter');
  await expect(frame(page).getByRole('heading')).toHaveText('Unsaved report');
  await expect(status).toBeHidden();
  expect(await buffer()).toEqual(before);
  await expect(scriptFrame(page)).toHaveCount(0);
});

test('retrying resource setup keeps edits static and preserves undo without another disk read', async ({ page }) => {
  await page.evaluate(() => window.productTest.failResources(true));
  await openReport(page);
  const reload = page.locator('.rw-preview-status').getByRole('button', { name: 'Reload' });
  await expect(reload).toBeEnabled();
  await toolbarAction(page, 'Split view').click();
  await page.locator('.rw-source .cm-content').press('ControlOrMeta+a');
  await page.keyboard.insertText(report('Edited'));
  await page.evaluate(() => window.productTest.failResources(false));
  await reload.click();
  await expectStatic(page, 'Edited');
  await expect(page.locator('.rw-preview-status')).toBeHidden();
  expect(await page.evaluate(() => window.productTest.counts().textReads)).toBe(1);
  await toolbarAction(page, 'Undo').click();
  await expectStatic(page);
});

test('failed or superseded activation returns to static and revokes a late lease', async ({ page }) => {
  await page.evaluate(() => window.productTest.htmlPreviews.fail(true));
  await openReport(page, true);
  await expect(page.getByText(/Local page scripts did not produce content/)).toBeVisible();
  await expectStatic(page);
  await page.evaluate(() => {
    window.productTest.htmlPreviews.fail(false);
    window.productTest.htmlPreviews.hold(true);
  });
  await runScripts(page);
  await expect.poll(() => activeLeases(page)).toBe(1);
  await row(page, 'notes.md').locator('.doc-activate').click();
  await expect(scriptFrame(page)).toHaveCount(0);
  await page.evaluate(() => window.productTest.htmlPreviews.hold(false));
  await expect.poll(() => activeLeases(page)).toBe(0);
  await row(page, 'report.html').locator('.doc-activate').click();
  await expectInteractive(page);
});


test('scripted HTML keeps file sharing available without covering the page with a selection hint', async ({ page }) => {
  await openReport(page);
  await expectInteractive(page);
  const shareSelection = page.locator('.share-selection');
  const shareToolbar = page.locator('.toolbar').getByRole('button', { name: 'Share with', exact: true });
  const hint = page.getByText('Switch to static preview to share a text selection.', { exact: true });
  await expect(hint).toHaveCount(0);
  await expect(shareToolbar).toBeEnabled();
  const heading = frame(page).getByRole('heading');
  await heading.click();
  await heading.evaluate(node => document.getSelection()?.selectAllChildren(node));
  await expect(shareSelection).toHaveCount(0);
  await toolbarAction(page, disable).click();
  await expectStatic(page);
  await heading.click();
  await heading.evaluate(node => document.getSelection()?.selectAllChildren(node));
  await expect(shareSelection).toHaveCount(0);
  await runScripts(page);
  await expectInteractive(page);
  await expect(shareSelection).toHaveCount(0);
  await expect(hint).toHaveCount(0);
  expect(await page.evaluate(() => window.productTest.share.calls().submitted.length)).toBe(0);
});
