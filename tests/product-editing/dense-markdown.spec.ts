import { expect, test } from '@playwright/test';
import { denseMarkdown } from '../markdown/dense';
import type {} from './fixture';

test('a newer document wins while a dense preview is staged in the background', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?locale=en');
  await page.waitForFunction(() => !!window.productTest);
  const interrupted = await page.evaluate(async body => {
    const workspace = window.productTest;
    await workspace.open(['other']);
    workspace.update('md', body);
    const staged = new Promise<void>(resolve => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('.rw-preview-root > [inert] .qf-md-preview-content strong')) return;
        observer.disconnect();
        resolve();
      });
      observer.observe(document.querySelector('.rw-preview-root')!, { childList: true, subtree: true });
    });
    const opening = workspace.open(['md']);
    await staged;
    const partial = document.querySelector('.rw-preview-root > [inert] .qf-md-preview-content')!;
    const unfinished = !partial.textContent?.includes('EndBlock');
    await workspace.app().activate('other');
    await opening;
    return unfinished;
  }, denseMarkdown());
  expect(interrupted).toBe(true);
  await expect(page.locator('.qf-md-preview-content')).toHaveText(/Second document\./);
  await expect(page.locator('.rw-preview-root > [inert]')).toHaveCount(0);
  expect(await page.evaluate(() => window.productTest.counts().commits)).toBe(0);
});

test('dense Markdown commits the whole document, searches across windows and switches cleanly', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?locale=en&watch-files');
  await page.waitForFunction(() => !!window.productTest);
  const text = denseMarkdown();
  await page.evaluate(body => {
    window.productTest.update('md', body);
    return window.productTest.open(['md']);
  }, text);
  const article = page.locator('.rw-preview-root > div:not([inert]) .qf-md-preview-content');
  await expect(article.locator('p').first()).toHaveText('InitialBlock0001Run01', { timeout: 12_000 });
  await expect(article.locator('p').last()).toHaveText('EndBlock');
  await expect(article.locator('h2')).toHaveCount(1749);
  await expect(article.locator('ul')).toHaveCount(1749);
  await expect(article.locator('li')).toHaveCount(3498);
  await expect(article.locator('a[role=link]')).toHaveCount(1749);
  const audit = () => article.evaluate(root => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
    let nodes = 0;
    while (walker.nextNode()) nodes++;
    return { nodes, paragraphs: [...root.querySelectorAll('p')].filter(p => p.textContent?.includes('Verify the result before shipping.')).length,
      emphasis: root.querySelectorAll('strong').length, height: root.scrollHeight };
  });
  const initial = await audit();
  expect(initial.nodes).toBeLessThanOrEqual(50_000);
  expect(initial.paragraphs).toBe(6996);
  expect(initial.emphasis).toBeGreaterThan(0);
  const first = article.locator('h2').first(), last = article.locator('h2').last();
  const formatted = (section: number) => article.locator('h2').nth(section - 1).locator('+ p strong');
  await expect(formatted(1)).toHaveText('the result');
  await article.evaluate(root => { root.parentElement!.scrollTop = root.scrollHeight; });
  await expect(article.locator('p').last()).toBeInViewport();
  await expect(formatted(1749)).toHaveText('the result');
  await expect(last).toBeInViewport();
  expect(await audit()).toEqual(initial);
  await article.locator('a').last().click();
  await expect(first).toBeInViewport();
  await expect(formatted(1)).toHaveText('the result');
  await page.evaluate(() => window.productTest.command('find'));
  const input = page.locator('.qf-preview-find input[type=search]'), output = page.locator('.qf-preview-find output');
  await input.fill('Section 875');
  await expect(output).toHaveText('1 / 1');
  await expect(article.locator('h2').nth(874)).toBeInViewport();
  await expect(formatted(875)).toHaveText('the result');
  await input.fill('EndBlock');
  await expect(article.locator('p').last()).toBeInViewport();
  await expect(page.locator('[data-qf-search-overlay] span').first()).toBeVisible();
  await input.fill('InitialBlock0001Run01');
  await expect(first).toBeInViewport();
  await input.press('Escape');
  expect(await page.evaluate(original => {
    const buffer = window.productTest.buffer('md');
    return !buffer.dirty && buffer.text === original && window.productTest.counts().commits === 0;
  }, text)).toBe(true);
  await page.evaluate(() => window.productTest.open(['other']));
  await expect(article).toContainText('Second document.');
  await expect(page.locator('.qf-md-preview-content')).toHaveCount(1);
  await expect(page.locator('[data-qf-search-overlay]')).toHaveCount(0);
});

test('the table viewport that takes a compact document to 50,001 nodes still triggers full source fallback', async ({ page }) => {
  // The worker charges 12,431 four-node paragraphs, 256 wrappers and 20
  // table nodes. The sanitized table needs one more node for its scroller.
  const text = 'a **b** c\n\n'.repeat(12_431) + '| k |\n|---|\n| v |\n';
  await page.goto('/tests/product-editing/fixture.html?locale=en&watch-files');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(body => {
    window.productTest.update('md', body);
    return window.productTest.open(['md']);
  }, text);
  await expect(page.locator('.rw-feedback')).toContainText(/Source.*50,000-node limit/, { timeout: 12_000 });
  await expect(page.locator('.qf-md-preview-content')).toHaveCount(0);
  await expect(page.locator('.rw-source .cm-content')).toBeVisible();
  expect(await page.evaluate(original => window.productTest.buffer('md').text === original, text)).toBe(true);
});
