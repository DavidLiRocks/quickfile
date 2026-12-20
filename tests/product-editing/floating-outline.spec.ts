import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

test.use({ hasTouch: true, reducedMotion: 'reduce' });

const sample = '# Changelog\n\n## Release\n\n### Added\n\n' + 'A reading paragraph.\n\n'.repeat(48)
  + '### Changed\n\n' + 'More content.\n\n'.repeat(50);

async function start(page: Page, text = sample) {
  await page.goto('/tests/product-editing/fixture.html?macos-titlebar');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(text => {
    window.productTest.update('md', text);
    return window.productTest.open(['md']);
  }, text);
  await expect(page.locator('.outline-panel, .outline-separator')).toHaveCount(0);
  await expect(page.locator('.floating-outline-rail')).toBeVisible();
}

test('Focus Mode exposes a navigable outline from source and keeps pin changes temporary', async ({ page }) => {
  await start(page);
  const rail = page.locator('.floating-outline-rail'), panel = page.locator('.floating-outline-panel');
  await page.getByRole('button', { name: '源文', exact: true }).click();
  await expect(rail).toBeHidden();
  await page.locator('.fullscreen-toggle').click();
  await expect(rail).toBeVisible();
  await rail.press('Enter');
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(rail).toBeFocused();
  await rail.hover();
  await panel.getByRole('button', { name: 'Changed', exact: true }).click();
  await expect.poll(() => page.locator('.qf-md-preview').evaluate(node => node.scrollTop)).toBeGreaterThan(500);
  await rail.hover();
  await panel.locator('.floating-outline-pin').click();
  await expect(panel.locator('.floating-outline-pin')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('button', { name: 'Changed', exact: true })).toHaveAttribute('aria-current', 'location');
  await page.keyboard.press('Escape');
  await expect(page.locator('.rw-source')).toBeVisible();
  await expect(page.locator('.rw-preview')).toBeHidden();
  await page.getByRole('button', { name: '预览', exact: true }).click();
  await expect(rail).toBeVisible();
});

test('green-button fullscreen preserves split, sidebar and pinned outline around Focus Mode', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: '双栏', exact: true }).click();
  const sidebar = page.locator('.sidebar-toggle');
  if (await sidebar.getAttribute('aria-expanded') === 'false') await sidebar.click();
  await page.evaluate(() => window.productTest.command('view-outline'));
  const panel = page.locator('.floating-outline-panel');
  await expect(panel).toBeVisible();
  await page.evaluate(() => window.productTest.systemFullscreen(true));
  const checkWorkspace = async () => {
    await expect(page.locator('.sidebar')).toBeVisible();
    await expect(page.locator('.rw-source .cm-content')).toBeEditable();
    await expect(page.locator('.rw-separator')).toBeVisible();
    await expect(page.locator('.rw-preview')).toBeVisible();
    await expect(page.locator('.fullscreen-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.reader-fullscreen-exit')).toBeHidden();
    await expect(panel).toBeVisible();
  };
  await checkWorkspace();
  await page.locator('.fullscreen-toggle').click();
  await expect(page.locator('.rw-source')).toBeHidden();
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(panel).toBeVisible();
  await panel.locator('.floating-outline-pin').click();
  await expect(page.locator('.floating-outline-rail')).toBeVisible();
  await page.locator('.reader-fullscreen-exit').click();
  await checkWorkspace();
  expect(await page.evaluate(() => window.productTest.fullscreen().actual)).toBe(true);
  await page.evaluate(() => window.productTest.systemFullscreen(false));
  await checkWorkspace();
});

test('Focus Mode keeps pinned HTML and PDF outlines outside their content area', async ({ page }) => {
  await start(page);
  for (const id of ['html', 'pdf']) {
    await page.evaluate(id => window.productTest.open([id]), id);
    await page.locator('.fullscreen-toggle').click();
    await page.locator('.floating-outline-rail').hover();
    await page.locator('.floating-outline-pin').click();
    const outline = (await page.locator('.floating-outline-panel').boundingBox())!;
    const content = (await page.locator('.rw-preview-root').boundingBox())!;
    expect(content.x).toBeGreaterThanOrEqual(outline.x + outline.width);
    await page.locator('.reader-fullscreen-exit').click();
    await expect(page.locator('.floating-outline-rail')).toBeVisible();
  }
});

test('hover reveals all levels without moving the reader; navigation, dismissal and pinning', async ({ page }) => {
  await start(page);
  const rail = page.locator('.floating-outline-rail'), panel = page.locator('.floating-outline-panel');
  const content = page.locator('.qf-md-preview-content');
  await expect(rail.locator('span')).toHaveCount(4);
  await expect(rail.locator('span').first()).toHaveClass(/current/);
  await expect(panel).toBeHidden();
  const before = (await content.boundingBox())!, box = (await rail.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(before.x);
  await rail.hover();
  await expect(panel).toBeVisible();
  const changed = panel.getByRole('button', { name: 'Changed', exact: true });
  await changed.hover();
  expect(await content.boundingBox()).toEqual(before);
  await page.mouse.move(800, 550);
  await expect(panel).toBeHidden();
  await rail.hover();
  await changed.click();
  await expect(panel).toBeHidden();
  await expect(rail.locator('span').nth(3)).toHaveClass(/current/);
  await expect.poll(() => page.locator('.qf-md-preview').evaluate(node => node.scrollTop)).toBeGreaterThan(500);
  expect(await page.evaluate(() => window.productTest.counts().navigations.length)).toBe(1);
  await rail.hover();
  await expect(changed).toHaveAttribute('aria-current', 'location');
  await page.locator('.qf-md-preview').hover();
  await page.mouse.wheel(0, -4000);
  await expect(rail.locator('span').first()).toHaveClass(/current/);
  await rail.hover();
  const pin = panel.locator('.floating-outline-pin'), original = await changed.elementHandle();
  await pin.click();
  await expect(rail).toBeHidden();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  expect(await changed.evaluate((node, original) => node === original, original)).toBe(true);
  await changed.click();
  await expect(changed).toHaveAttribute('aria-current', 'location');
  await page.mouse.click(800, 550);
  await page.keyboard.press('Escape');
  await expect(panel).toBeVisible();
  await pin.click();
  await expect(rail).toBeVisible();
  await expect(panel).toBeHidden();
  expect((await content.boundingBox())!.x).toBe(before.x);
});

test('pin shows a tilted gray outline or an upright filled accent in both themes', async ({ page }) => {
  await start(page);
  const pin = page.locator('.floating-outline-pin'), icon = pin.locator('svg');
  const path = icon.locator('path').first(), stem = icon.locator('path').nth(1);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await page.locator('.floating-outline-rail').hover();
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    await expect(path).toHaveCSS('fill', 'none');
    await expect(icon).not.toHaveCSS('transform', 'none');
    const accent = colorScheme === 'light' ? 'rgb(23, 106, 196)' : 'rgb(120, 186, 255)';
    await expect(path).not.toHaveCSS('stroke', accent);
    await pin.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await expect(icon).toHaveCSS('transform', 'none');
    await expect(path).toHaveCSS('fill', accent);
    await expect(path).toHaveCSS('stroke', accent);
    await expect(stem).toHaveCSS('stroke', accent);
    await expect(stem).toHaveCSS('fill', 'none');
    await pin.click();
    await expect(page.locator('.floating-outline-rail')).toBeVisible();
  }
});

test('pin borrows the left margin, then shifts and finally narrows the article on resize', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 760 });
  await start(page);
  const article = page.locator('.qf-md-preview-content'), panel = page.locator('.floating-outline-panel');
  const before = (await article.boundingBox())!;
  await page.locator('.floating-outline-rail').hover();
  await panel.locator('.floating-outline-pin').click();
  await expect(panel).toHaveCSS('box-shadow', 'none');
  await expect(panel).toHaveCSS('border-right-width', '0px');
  await expect(panel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  expect(await article.boundingBox()).toEqual(before);
  for (const width of [1800, 1280, 1040, 700, 1800]) {
    await page.setViewportSize({ width, height: 760 });
    const preview = (await page.locator('.rw-preview').boundingBox())!;
    const pinned = (await panel.boundingBox())!, body = (await article.boundingBox())!;
    expect(pinned.x).toBeGreaterThanOrEqual(preview.x);
    const gap = body.x - pinned.x - pinned.width;
    expect(gap).toBeGreaterThanOrEqual(18);
    expect(gap).toBeLessThanOrEqual(32);
    if (width === 1800) expect(body).toEqual(before);
    else {
      expect(pinned.x - preview.x).toBeLessThan(10);
      if (width === 1280) expect(body.width).toBe(760);
      else {
        expect(body.width).toBeLessThan(760);
        expect(preview.x + preview.width - body.x - body.width).toBeCloseTo(32, 0);
      }
    }
  }
});

test('keyboard and touch reach the whole outline and reveal the current row on reopen', async ({ page }) => {
  await start(page, Array.from({ length: 90 }, (_, i) => `# Part ${i}\n\n${'Text.\n\n'.repeat(10)}`).join(''));
  const rail = page.locator('.floating-outline-rail'), panel = page.locator('.floating-outline-panel');
  await expect(rail.locator('span')).toHaveCount(40);
  await rail.press('Enter');
  await expect(panel.locator('.floating-outline-list button')).toHaveCount(90);
  const last = panel.getByRole('button', { name: 'Part 89' });
  await page.keyboard.press('End');
  await expect(last).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(rail).toBeFocused();
  await rail.tap();
  await last.tap();
  await expect(rail.locator('span').last()).toHaveClass(/current/);
  await rail.tap();
  await expect(last).toBeInViewport();
  await expect(last).toHaveAttribute('aria-current', 'location');
  await page.mouse.click(800, 550);
  await expect(panel).toBeHidden();
});

test('the rail follows the preview pane and never carries titles into another file', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await start(page);
  await page.setViewportSize({ width: 700, height: 560 });
  const rail = page.locator('.floating-outline-rail'), panel = page.locator('.floating-outline-panel');
  await page.getByRole('button', { name: '双栏', exact: true }).click();
  await expect(rail).toBeVisible();
  const box = (await page.locator('.rw-preview').boundingBox())!;
  const narrow = (await rail.boundingBox())!;
  expect(narrow.x).toBeGreaterThanOrEqual(box.x);
  expect(narrow.x + narrow.width).toBeLessThanOrEqual((await page.locator('.qf-md-preview-content').boundingBox())!.x);
  await rail.hover();
  await expect(panel).toBeVisible();
  const popup = (await panel.boundingBox())!;
  expect(popup.x + popup.width).toBeLessThanOrEqual(box.x + box.width);
  await page.getByRole('button', { name: '源文', exact: true }).click();
  await expect(rail).toBeHidden();
  await page.evaluate(() => window.productTest.open(['other']));
  await rail.hover();
  await expect(panel).toContainText('Other');
  await expect(panel).not.toContainText('Changelog');
  await page.evaluate(() => window.productTest.open(['plain']));
  await expect(rail).toHaveCount(0);
});

test('pin stays in the preview across modes and files and releases space when unavailable', async ({ page }) => {
  await start(page);
  await page.setViewportSize({ width: 780, height: 560 });
  await page.evaluate(() => window.productTest.command('view-outline'));
  const panel = page.locator('.floating-outline-panel');
  await expect(panel).toBeVisible();
  await page.getByRole('button', { name: '双栏', exact: true }).click();
  await expect(page.locator('.rw-source')).toBeVisible();
  const preview = (await page.locator('.rw-preview').boundingBox())!;
  const pinned = (await panel.boundingBox())!;
  expect(pinned.x).toBeGreaterThanOrEqual(preview.x);
  expect(pinned.x + pinned.width).toBeLessThan((await page.locator('.qf-md-preview-content').boundingBox())!.x);
  await page.getByRole('button', { name: '源文', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(page.locator('.floating-outline')).toHaveCount(0);
  await page.getByRole('button', { name: '预览', exact: true }).click();
  await expect(panel).toBeVisible();
  await page.evaluate(() => {
    window.productTest.update('other', 'No headings here.');
    return window.productTest.open(['other']);
  });
  await expect(page.locator('.floating-outline')).toHaveCount(0);
  await expect(page.locator('.outline-toggle')).toHaveCount(0);
  for (const id of ['pdf', 'html']) {
    await page.evaluate(id => window.productTest.open([id]), id);
    await expect(panel).toBeVisible();
    await expect(panel).not.toContainText('Changelog');
    const outline = (await panel.boundingBox())!, root = (await page.locator('.rw-preview-root').boundingBox())!;
    expect(root.x).toBeGreaterThanOrEqual(outline.x + outline.width);
  }
});

test('floating titles navigate the live HTML and PDF previews and skip invalid bookmarks', async ({ page }) => {
  await start(page);
  const rail = page.locator('.floating-outline-rail'), panel = page.locator('.floating-outline-panel');
  await page.evaluate(() => {
    window.productTest.update('html', '<h1>Top</h1>' + '<p>Content</p>'.repeat(80) + '<h2>Last</h2>');
    return window.productTest.open(['html']);
  });
  await rail.hover();
  await panel.getByRole('button', { name: 'Last' }).click();
  await expect.poll(() => page.frameLocator('.html-reader').locator('body').evaluate(() => window.scrollY)).toBeGreaterThan(500);
  await page.evaluate(() => window.productTest.open(['pdf']));
  await rail.hover();
  await expect(panel.getByRole('button', { name: 'Broken bookmark' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Middle' }).click();
  await expect.poll(() => page.locator('.qf-pdf-scroll').evaluate(el => el.scrollTop)).toBeGreaterThan(100);
});
