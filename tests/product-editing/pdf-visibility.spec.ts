import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

async function jump(page: Page, number: number) {
  await page.locator('.rw-page-button').click();
  const field = page.locator('.rw-popover input[type=number]');
  await field.fill(String(number));
  await field.press('Enter');
}

async function checkPage(page: Page, number: number, total: number) {
  const target = page.locator(`.rw-preview-root > div:not([inert]) [data-page="${number}"][data-state=ready]`);
  await expect(page.locator('.rw-page-button')).toHaveText(`${number} / ${total}`);
  await expect(target).toBeInViewport();
  const proof = await target.evaluate(async node => {
    const canvas = node.querySelector('canvas')!;
    await window.productTest.waitForPdfFrames(canvas, 6000);
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] && data[i] < 220 && data[i + 1] < 220 && data[i + 2] < 220) ink++;
    }
    return { ink, text: node.querySelector('.qf-pdf-text')?.textContent };
  });
  expect(proof.text).toMatch(new RegExp(`Selectable offline text ${number}(?![0-9])`));
  expect(proof.ink).toBeGreaterThan(100);
}

// Suspend real animation callbacks as soon as the return page is ready.
// PDF.js will be painting a neighbor while the acceptance probe needs two frames.
async function pauseOnReturn(page: Page) {
  const pause = await page.evaluateHandle(() => {
    let hidden = false, token = 0;
    const held = new Map<number, FrameRequestCallback>();
    const schedule = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    Object.defineProperties(document, {
      hidden: { get: () => hidden },
      visibilityState: { get: () => hidden ? 'hidden' : 'visible' },
    });
    window.requestAnimationFrame = callback => {
      if (!hidden) return schedule(callback);
      held.set(--token, callback);
      return token;
    };
    window.cancelAnimationFrame = id => { if (id < 0) held.delete(id); else cancel(id); };
    const root = document.querySelector('.rw-preview-root')!;
    let outcome = 'pending';
    const watch = new MutationObserver(() => {
      const canvas = root.querySelector<HTMLCanvasElement>('[data-page="1"][data-state=ready] canvas');
      if (!canvas) return;
      watch.disconnect();
      hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
      window.productTest.waitForPdfFrames(canvas, 6000).then(
        () => { outcome = 'visible'; }, error => { outcome = error.message; });
    });
    watch.observe(root, { subtree: true, attributes: true, attributeFilter: ['data-state'] });
    return {
      status: () => ({ hidden, pending: held.size > 0, outcome, neighbor: root.querySelector<HTMLElement>('[data-page="2"]')?.dataset.state }),
      resume() {
        hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
        for (const callback of held.values()) schedule(callback);
        held.clear();
      },
    };
  });
  await jump(page, 1);
  await expect.poll(() => pause.evaluate(p => p.status())).toEqual({
    hidden: true, pending: true, outcome: 'pending', neighbor: 'rendering',
  });
  return pause;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?locale=en');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(() => {
    window.productTest.samplePdf(1000);
    return window.productTest.open(['pdf']);
  });
  await checkPage(page, 1, 1000);
  await jump(page, 500);
  await checkPage(page, 500, 1000);
  await jump(page, 1000);
  await checkPage(page, 1000, 1000);
});

test('resume the visible PDF proof before previewing history and rereading the current file', async ({ page }) => {
  const pause = await pauseOnReturn(page);
  await pause.evaluate(p => p.resume());
  await expect.poll(() => pause.evaluate(p => p.status())).toMatchObject({ outcome: 'visible', neighbor: 'ready' });
  await checkPage(page, 1, 1000);
  await page.evaluate(() => window.productTest.history.replacePdf());
  await checkPage(page, 1, 4);
  const history = page.getByRole('button', { name: 'Version history', exact: true });
  await history.click();
  await page.getByRole('button', { name: /^Version .?2/ }).click();
  await checkPage(page, 1, 2);
  await expect(page.locator('.rw-preview-status')).toHaveText('Version 2');
  // A newer live revision must be read from disk, not the pre-history preview.
  await page.evaluate(() => window.productTest.samplePdf(5));
  await history.click();
  await page.getByRole('button', { name: 'Current version', exact: true }).click();
  await checkPage(page, 1, 5);
  await expect(page.locator('.rw-preview-status')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.productTest.history.pdfReads())).toBe(1);
  await page.evaluate(() => window.productTest.open(['other']));
  await expect.poll(() => page.evaluate(() => window.productTest.history.pdfReads())).toBe(0);
  await page.evaluate(() => window.productTest.app().activate('pdf'));
  await checkPage(page, 1, 5);
  expect(await page.evaluate(() => window.productTest.history.pdfReads())).toBe(1);
  expect(await page.evaluate(() => window.productTest.counts().commits)).toBe(0);
});

test('quit releases a hidden PDF without resuming frames and rejects the late canvas', async ({ page }) => {
  const pause = await pauseOnReturn(page);
  await page.evaluate(() => window.productTest.nativeClose('hidden-pdf'));
  await expect.poll(() => page.evaluate(() => window.productTest.closeGate()?.allowed)).toBe(true);
  expect(await page.evaluate(() => window.productTest.history.pdfReads())).toBe(0);
  await pause.evaluate(p => p.resume());
  await expect.poll(() => pause.evaluate(p => p.status().outcome)).toBe('PDF_PROBE_STALE');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('.qf-pdf-canvas')).toHaveCount(0);
  expect(await page.evaluate(() => window.productTest.history.pdfReads())).toBe(0);
});
