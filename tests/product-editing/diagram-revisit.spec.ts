import { expect, test } from '@playwright/test';
import type {} from './fixture';

test('a repeat visit decodes a fresh image without reloading the runner or sharing diagrams between documents', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/tests/product-editing/fixture.html?locale=en');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(async () => {
    const t = window.productTest;
    const markdown = '# Local\n\n```mermaid\nflowchart LR\nA[Read] --> B[Verify]\n```\n';
    t.update('md', markdown);
    t.update('other', markdown);
    await t.open(['md', 'other', 'plain']);
  });
  const frame = page.locator('iframe.measurement-frame');
  const image = page.locator('[data-qf-diagram] img');
  const svg = () => image.evaluate(async node => (await fetch((node as HTMLImageElement).src)).text());
  async function visit(id: string) {
    await page.evaluate(id => window.productTest.app().activate(id), id);
    await page.waitForFunction(id => {
      const t = window.productTest, state = t.snapshot();
      return state.activeDocumentId === id && t.app().isInteractive(id, state.generation);
    }, id);
    if (id === 'plain') {
      await expect(frame).toHaveCount(0);
      await expect(image).toHaveCount(0);
      return;
    }
    await expect.poll(() => image.evaluateAll(nodes => (nodes[0] as HTMLImageElement | undefined)?.naturalWidth ?? 0),
      { timeout: 15_000 }).toBeGreaterThan(0);
  }
  await visit('md');
  await expect(frame).toHaveCount(1);
  const first = await image.getAttribute('src');
  expect(first).toMatch(/^blob:/);
  const light = await svg();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(image).not.toHaveAttribute('src', first!);
  const dark = await svg();
  expect(dark).not.toBe(light);
  await visit('plain');
  await page.emulateMedia({ colorScheme: 'light' });
  await visit('other');
  await expect(frame).toHaveCount(1);
  await visit('plain');
  await visit('md');
  await expect(frame).toHaveCount(0);
  const second = await image.getAttribute('src');
  expect(second).toMatch(/^blob:/);
  expect(second).not.toBe(first);
  expect(await svg()).toBe(light);
  const expand = page.locator('[data-diagram-action="expand"]');
  await expand.click();
  await expect(page.locator('dialog.qf-diagram-modal[open] img')).toHaveAttribute('src', second!);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('dialog.qf-diagram-modal[open] img')).not.toHaveAttribute('src', second!);
  await page.locator('.qf-diagram-modal-close').click();
  await expect(expand).toBeFocused();
  expect(await svg()).toBe(dark);
  await expect(frame).toHaveCount(0);
  await visit('plain');
});
