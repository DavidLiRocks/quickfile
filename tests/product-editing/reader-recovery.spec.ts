import { expect, test } from '@playwright/test';
import type {} from './fixture';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?locale=en&watch-files');
  await page.waitForFunction(() => !!window.productTest);
});

test('a page limit shows the PDF error in the reading pane and reloads the corrected file', async ({ page }) => {
  await page.evaluate(() => {
    window.productTest.samplePdf(1001);
    return window.productTest.open(['pdf']);
  });
  const status = page.locator('.rw-preview-status');
  await expect(status).toContainText('1,000-page limit');
  await expect.poll(() => page.evaluate(() => window.productTest.watchedId())).toBe('pdf');
  await expect(page.getByRole('button', { name: /Diagnostics: / })).toHaveCount(0);
  await page.evaluate(() => window.productTest.samplePdf(3));
  await status.getByRole('button', { name: 'Reload' }).click();
  await expect(page.locator('.qf-pdf-text').first()).toContainText('QuickFile PDF page 1');
  await expect(status).toBeHidden();
});

for (const cancel of [false, true]) {
  test(`quit cancels a stalled PDF read and ${cancel ? 'restores the PDF after cancellation' : 'releases the pending lease before exit'}`, async ({ page }) => {
    await page.evaluate(() => {
      window.productTest.history.hold('pdf:range');
      window.productTest.samplePdf(3);
      return window.productTest.open(['pdf']);
    });
    await expect.poll(() => page.evaluate(() => window.productTest.history.pdfReads())).toBe(1);
    await page.evaluate(cancel => {
      window.productTest.failSession(cancel);
      window.productTest.nativeClose('pdf-quit');
    }, cancel);
    await expect.poll(() => page.evaluate(() => window.productTest.history.pdfReads()), { timeout: 3000 }).toBe(0);
    if (cancel) {
      await expect(page.getByRole('button', { name: 'Cancel Quit' })).toBeVisible();
      await page.evaluate(() => {
        window.productTest.failSession(false);
        window.productTest.samplePdf(4);
        window.productTest.history.release('pdf:range');
      });
      await page.getByRole('button', { name: 'Cancel Quit' }).click();
      await expect(page.locator('.rw-page-button')).toHaveText('1 / 4');
      await expect(page.locator('.qf-pdf-text').first()).toContainText('QuickFile PDF page 1');
      expect(await page.evaluate(() => window.productTest.closeGate()!.canceled)).toEqual(['pdf-quit']);
      expect(await page.evaluate(() => window.productTest.history.pdfReads())).toBe(1);
    } else {
      await expect.poll(() => page.evaluate(() => window.productTest.closeGate()!.allowed)).toBe(true);
      await page.evaluate(() => window.productTest.history.release('pdf:range'));
      await expect(page.locator('.qf-pdf-canvas')).toHaveCount(0);
    }
  });
}

test('over-budget Markdown opens the full current source and can find its tail without changing disk', async ({ page }) => {
  const body = '# Dense\n\n' + '- **value** [link](#dense)\n'.repeat(12_000) + '\nTailMarker';
  await page.evaluate(text => {
    window.productTest.update('md', text);
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(value: string) { document.body.dataset.exactCopy = String(value === text); },
    } });
    return window.productTest.open(['md']);
  }, body);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
  const source = page.locator('.rw-source .cm-content');
  await expect(source).toBeVisible();
  await expect(page.locator('.rw-modes').getByRole('button', { name: 'Source', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.rw-feedback')).toContainText(/Source.*50,000-node limit/);
  await expect(page.locator('.qf-md-preview-content')).toHaveCount(0);
  await expect(source).toContainText('Dense');
  await page.locator('.rw-toolbar').getByRole('button', { name: 'Copy', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Copy Markdown', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-exact-copy', 'true');
  await page.evaluate(() => window.productTest.command('find'));
  const find = page.locator('.rw-search input[type=search]');
  await find.fill('TailMarker');
  await find.press('Enter');
  await expect(source).toContainText('TailMarker');
  expect(await page.evaluate(text => {
    const buffer = window.productTest.buffer('md');
    return !buffer.dirty && buffer.text === text && window.productTest.counts().commits === 0;
  }, body)).toBe(true);
  await find.press('Escape');
  await page.locator('.rw-modes').getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.locator('.rw-preview-status')).toContainText('50,000-node limit');
  await page.evaluate(() => window.productTest.open(['other']));
  await expect(page.locator('.qf-md-preview-content')).toContainText('Second document.');
  await expect(page.locator('.rw-source')).toBeHidden();
});
