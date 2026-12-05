import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

const enable = 'Enable HTML scripts', disable = 'Return to static preview';
const frame = (page: Page) => page.frameLocator('.rw-preview-root > div:not([inert]) iframe.html-reader');
const scriptFrame = (page: Page) => page.locator('iframe[src*="/__product-html/"]');
const toolbarAction = (page: Page, name: string) => page.getByRole('toolbar').getByRole('button', { name, exact: true });
const activeLeases = (page: Page) => page.evaluate(() => window.productTest.htmlPreviews.active());
const row = (page: Page, name: string) => page.getByRole('listitem').filter({ hasText: name });
const report = (title: string) => `<h1>${title}</h1><button id="count">Static</button>
  <script>
    const button = document.querySelector('#count');
    let count = 0;
    button.disabled = false;
    button.textContent = 'Count 0';
    button.addEventListener('click', () => button.textContent = 'Count ' + ++count);
  </script>`;

async function openReport(page: Page, withNotes = false) {
  await page.evaluate(withNotes => {
    const { reportId, notesId } = window.productTest.htmlPreviews;
    window.productTest.picker(withNotes ? [notesId, reportId] : [reportId]);
  }, withNotes);
  await page.locator('.open-slot').getByRole('button', { name: 'Open files' }).click();
}
async function runScripts(page: Page) {
  await toolbarAction(page, enable).click();
  await page.getByRole('dialog').getByRole('button', { name: enable, exact: true }).click();
}
async function expectStatic(page: Page, heading = 'Report') {
  await expect(frame(page).getByRole('heading', { name: heading, exact: true })).toBeVisible();
  await expect(frame(page).getByRole('button', { name: 'Static' })).toBeVisible();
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
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: htmlPage.html,
        headers: { 'content-security-policy': `default-src 'none'; script-src ${url.origin}/__product-html/; style-src 'unsafe-inline'` } });
    } else if (name === '__qf_bridge.js') {
      await route.fulfill({ response: await route.fetch({ url: new URL('/runtime/html-product-bridge.js', url).href }) });
    } else {
      const index = /^__qf_inline_(\d+)\.js$/.exec(name);
      const source = index && htmlPage.inlineScripts[Number(index[1])];
      if (typeof source === 'string') await route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: source });
      else await route.fulfill({ status: 404 });
    }
  });
  await page.goto('/tests/product-editing/fixture.html?html-scripts');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(text => window.productTest.update(window.productTest.htmlPreviews.reportId, text), report('Report'));
});

test('HTML starts static, asks for confirmation and releases the lease on revocation', async ({ page }) => {
  await openReport(page);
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

test('switching, closing, reopening and session restore drop HTML authorization for identical content', async ({ page }) => {
  await openReport(page, true);
  await runScripts(page);
  await expectInteractive(page);
  await row(page, 'notes.md').locator('.doc-activate').click();
  await expect(page.locator('.rw-preview-root').getByRole('heading', { name: 'Other' })).toBeVisible();
  await expect.poll(() => activeLeases(page)).toBe(0);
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
  await expectStatic(page);
  await runScripts(page);
  await expectInteractive(page);
  await page.evaluate(async text => {
    const { reportId } = window.productTest.htmlPreviews;
    sessionStorage.setItem('reading-entrypaths', JSON.stringify({ disk: { [reportId]: text } }));
    await window.productTest.app().flush();
  }, report('Report'));
  await page.reload();
  await expectStatic(page);
  await runScripts(page);
  await expectInteractive(page);
  await openReport(page);
  await expectStatic(page);
});

test('editing in split view immediately drops the running preview and Undo stays static', async ({ page }) => {
  await openReport(page);
  await toolbarAction(page, 'Split view').click();
  await runScripts(page);
  await expectInteractive(page);
  await page.locator('.rw-source .cm-content').click();
  await page.keyboard.insertText('edited');
  await expect(scriptFrame(page)).toHaveCount(0);
  await expect.poll(() => activeLeases(page)).toBe(0);
  await toolbarAction(page, 'Undo').click();
  await expectStatic(page);
});

test('watch replacement revokes running scripts and invalidates a pending confirmation', async ({ page }) => {
  await openReport(page);
  await runScripts(page);
  await expectInteractive(page);
  await page.evaluate(text => window.productTest.htmlPreviews.externalUpdate(text), report('External report'));
  await expectStatic(page, 'External report');
  await toolbarAction(page, enable).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.evaluate(text => window.productTest.htmlPreviews.externalUpdate(text), report('Second update'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectStatic(page, 'Second update');
});

test('failed or superseded activation returns to static and revokes a late lease', async ({ page }) => {
  await openReport(page, true);
  await page.evaluate(() => window.productTest.htmlPreviews.fail(true));
  await runScripts(page);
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
  await expectStatic(page);
});
