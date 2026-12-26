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

test('dense staging sizes repeated paragraphs early and rechecks layout before commit', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?locale=en');
  await page.waitForFunction(() => !!window.productTest);
  // Make an unwrapped paragraph visibly shorter than its formatted reference.
  await page.addStyleTag({ content: '.qf-md-preview-content :is(strong, em) { font-size: 2em }' });
  const staged = await page.evaluate(() => new Promise<number[]>(resolve => {
    const workspace = window.productTest;
    workspace.update('md', 'one **bold** run\n\n'.repeat(4600) + '检查*italic*内容\n\n'.repeat(4600) + 'EndBlock');
    const observer = new MutationObserver(() => {
      const article = document.querySelector<HTMLElement>('.rw-preview-root > [inert] .qf-md-preview-content');
      const plain = article?.querySelector<HTMLElement>('p:not(:has(strong))');
      if (!article || !plain || article.querySelector('em')) return;
      observer.disconnect();
      resolve([article.querySelector('p')!.offsetHeight, plain.offsetHeight]);
      // Invalidate the early sample before the second group even exists.
      article.style.fontSize = '24px';
    });
    observer.observe(document.body, { childList: true, subtree: true });
    void workspace.open(['md']);
  }));
  expect(staged[0]).toBeGreaterThan(0);
  expect(staged[1]).toBe(staged[0]);
  const article = page.locator('.rw-preview-root > div:not([inert]) .qf-md-preview-content');
  await expect(article.locator('p').last()).toHaveText('EndBlock');
  const heights = await article.evaluate(root => [0, 4500, 4600, 9100].map(i => (root.children[i] as HTMLElement).offsetHeight));
  expect(heights[0]).toBeGreaterThan(staged[0]);
  expect(heights[1]).toBe(heights[0]);
  expect(heights[3]).toBe(heights[2]);
  // The second group has script boundaries across the emphasis markup.
  await expect(article.locator('p[data-qf-spaced]')).toHaveCount(4600);
  await expect(article.locator('p').nth(4500)).toHaveAttribute('data-qf-spaced', '');
  await expect(article.locator('p').nth(9100)).not.toHaveAttribute('data-qf-spaced', '');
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
  for (const input of ['pointer', 'keyboard']) {
    await article.evaluate(root => { root.parentElement!.scrollTop = root.scrollHeight; });
    await expect(article.locator('p').last()).toBeInViewport();
    await expect(formatted(1749)).toHaveText('the result');
    await expect(last).toBeInViewport();
    expect(await audit()).toEqual(initial);
    const link = article.locator('a').last();
    if (input === 'pointer') await link.click();
    else await link.press('Enter');
    await expect(first).toBeInViewport();
    await expect(formatted(1)).toHaveText('the result');
  }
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

test('interleaved dense windows rewrap the right text at either edge and between siblings', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?locale=en');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(() => {
    const group = '**lead** tail\n\nhead *middle* tail\n\nhead ~~end~~\n\n==only==\n\n';
    window.productTest.update('md', group.repeat(3000) + 'EndBlock');
    return window.productTest.open(['md']);
  });
  const article = page.locator('.rw-preview-root > div:not([inert]) .qf-md-preview-content');
  await expect(article.locator('p').last()).toHaveText('EndBlock', { timeout: 12_000 });
  for (const index of [11996, 6000, 0]) {
    await article.evaluate((root, i) => root.children[i].scrollIntoView({ block: 'center', behavior: 'instant' }), index);
    await expect.poll(() => article.evaluate((root, i) =>
      [0, 1, 2, 3].map(offset => root.children[i + offset].innerHTML), index)).toEqual([
      '<strong>lead</strong> tail', 'head <em>middle</em> tail', 'head <s>end</s>', '<mark>only</mark>',
    ]);
    await expect(article.locator('strong, em, s, mark')).toHaveCount(4 * 256);
  }
});

test('dense sanitizer batches preserve accessible siblings and copy the entire committed body', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?locale=en');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(text => {
    // Capture the real toolbar payload without writing the system clipboard.
    const expected = text.replace(/^#+ |^- /gm, '').replaceAll('**', '').replaceAll('[link](#stress-test)', 'link');
    const normalize = (value: string) => value.replace(/\s+/g, ' ').trim();
    Object.defineProperty(navigator, 'clipboard', { value: {
      async write([item]: ClipboardItem[]) {
        const plain = await (await item.getType('text/plain')).text();
        const rich = await (await item.getType('text/html')).text();
        document.body.dataset.copyComplete = String(normalize(plain) === normalize(expected) &&
          (rich.match(/<\/ul><h2>/g) ?? []).length === 1748 &&
          (rich.match(/<a>link<\/a>/g) ?? []).length === 1749 &&
          rich.includes('<strong>the result</strong>') && rich.endsWith('<p>EndBlock</p>') &&
          !/data-qf-|href=|style=/.test(rich));
      },
    } });
    window.productTest.update('md', text);
    return window.productTest.open(['md']);
  }, denseMarkdown());
  const article = page.locator('.rw-preview-root > div:not([inert]) .qf-md-preview-content');
  await expect(article.getByRole('heading', { level: 2 })).toHaveCount(1749, { timeout: 12_000 });
  for (const section of [2, 875, 1749]) {
    await expect(article.getByRole('heading', { level: 2 }).nth(section - 1)).toHaveAccessibleName('Section ' + section);
    await expect(article.getByRole('list').nth(section - 2).getByRole('link')).toHaveAccessibleName('link');
  }
  await page.locator('.rw-toolbar').getByRole('button', { name: 'Copy', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Copy Rich Text', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-copy-complete', 'true');
  await expect(page.locator('.rw-copy-measure')).toHaveCount(0);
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
