import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type {} from './fixture';

const old = '# Previous\n\n' + 'Previous document paragraph.\n\n'.repeat(350) + '\n[Next](other.md)';
const body = await readFile(new URL('../../docs/specs/0.2/acceptance.md', import.meta.url), 'utf8');
const samples = { md: old, other: body, html: '<h1>New HTML</h1>' + '<h2>Section</h2><p>Paragraph.</p>'.repeat(150), plain: 'Line\n'.repeat(400), code: JSON.stringify(Array.from({ length: 250 }, (_, value) => ({ value }))) };
const errors = new WeakMap<Page, Error[]>();
test.beforeEach(async ({ page }) => { const list: Error[] = []; errors.set(page, list); page.on('pageerror', error => list.push(error)); });
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); });
async function ready(page: Page, id: string) {
  await expect.poll(() => page.evaluate(id => { const state = window.productTest.snapshot(); return state.activeDocumentId === id && !state.pending && window.productTest.app().isInteractive(id, state.generation) && window.productTest.queue() === 0; }, id)).toBe(true);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}
async function atTop(page: Page, id: string) {
  const selector = id === 'other' ? '.qf-md-preview' : id === 'pdf' ? '.qf-pdf-scroll' : '.rw-source .cm-scroller';
  if (id === 'html') await page.getByRole('button', { name: '文档大纲', exact: true }).click();
  // Observe beyond the initial ready frame to catch delayed restore/reflow writes.
  for (let i = 0; i < 6; i++) {
    const top = id === 'html' ? await page.frameLocator('.html-reader').locator('body').evaluate(() => scrollY)
      : await page.locator(selector).evaluate(node => node.scrollTop);
    expect(top, `sample ${i}`).toBeLessThanOrEqual(1);
    if (id === 'html') await expect(page.locator('.floating-outline-list button').first()).toHaveAttribute('aria-current', 'location');
    else if (['other', 'pdf'].includes(id)) await expect(page.locator('.floating-outline-rail span').first()).toHaveClass(/current/);
    await page.waitForTimeout(300);
  }
}
async function boot(page: Page, previous?: string, coldOpen?: string[]) {
  await page.addInitScript(input => { if (window === top) sessionStorage.setItem('reading-entrypaths', JSON.stringify(input)); }, { disk: samples, previous, coldOpen, restoreDelayMs: 150 });
  await page.goto('/tests/product-editing/fixture.html'); await page.waitForFunction(() => !!window.productTest);
}
test('the first queued PDF stays visible after the empty reader clears', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => window.productTest.publishFirstBatch('pdf'));
  await ready(page, 'pdf');
  await expect(page.locator('.qf-pdf-canvas').first()).toBeVisible();
});
for (const id of ['other', 'html', 'plain', 'code', 'pdf']) {
  for (const previous of [undefined, 'md']) test(`cold system open ${id} starts at top ${previous ? 'while recovering a previous scrolled session' : 'with an empty session'}`, async ({ page }) => {
    await boot(page, previous, [id]); await ready(page, id); await atTop(page, id);
  });
  test(`warm system open ${id} starts at top after another document has scrolled`, async ({ page }) => {
    await boot(page); await page.evaluate(() => window.productTest.open(['md'])); await ready(page, 'md');
    const preview = page.locator('.qf-md-preview'); await preview.hover(); await page.mouse.wheel(0, 2500);
    await expect.poll(() => preview.evaluate(node => node.scrollTop)).toBeGreaterThan(1800);
    await page.evaluate(id => window.productTest.systemOpen([id]), id); await ready(page, id); await atTop(page, id);
  });
  test(`document link opens fresh ${id} at top and returning retains the source position`, async ({ page }) => {
    await boot(page); await page.evaluate(id => { window.productTest.update('md', '# Source\n\n' + 'Source paragraph.\n\n'.repeat(300) + `\n[Next](${id === 'other' ? 'other.md' : id === 'plain' ? 'plain.txt' : id === 'code' ? 'code.json' : id + '.' + id})`); return window.productTest.open(['md']); }, id);
    await ready(page, 'md'); const link = page.locator('.qf-md-preview').getByRole('link', { name: 'Next', exact: true });
    await link.scrollIntoViewIfNeeded(); const sourceTop = await page.locator('.qf-md-preview').evaluate(node => node.scrollTop);
    await link.click(); await ready(page, id); await atTop(page, id);
    await page.getByRole('button', { name: '返回来源：\u2068md.md\u2069（\u2068Alt+←\u2069）', exact: true }).click(); await ready(page, 'md');
    await expect.poll(() => page.locator('.qf-md-preview').evaluate((node, top) => Math.abs(node.scrollTop - top), sourceTop)).toBeLessThan(40);
  });
}
