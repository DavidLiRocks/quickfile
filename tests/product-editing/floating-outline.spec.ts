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

test('Focus Mode keeps docked HTML and pinned PDF outlines outside their content area', async ({ page }) => {
  await start(page);
  await page.evaluate(() => window.productTest.update('html', '<h1>Guide</h1><h2>Chapter</h2><h3>Section</h3>'));
  for (const id of ['html', 'pdf']) {
    await page.evaluate(id => window.productTest.open([id]), id);
    await page.locator('.fullscreen-toggle').click();
    if (id === 'html') {
      const button = page.locator('.app-shell > .html-outline-toggle');
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('.floating-outline-panel .outline-levels')).toBeVisible();
      await expect(page.locator('.floating-outline-pin')).toHaveCount(0);
    } else {
      await page.locator('.floating-outline-rail').hover();
      await page.locator('.floating-outline-pin').click();
    }
    const outline = (await page.locator('.floating-outline-panel').boundingBox())!;
    const content = (await page.locator('.rw-preview-root').boundingBox())!;
    expect(content.x).toBeGreaterThanOrEqual(outline.x + outline.width);
    await page.locator('.reader-fullscreen-exit').click();
    await expect(page.locator(id === 'html' ? '.rw-toolbar .html-outline-toggle' : '.floating-outline-rail')).toBeVisible();
    await expect(page.locator('.floating-outline-panel')).toBeHidden();
  }
});

test('HTML toolbar toggles a compact column without covering the page or closing on outside clicks', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?macos-titlebar');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(() => {
    window.productTest.update('html', '<style>body{margin:0}summary{line-height:40px}</style>' +
      '<details><summary>Left edge</summary>Open</details><h1>Top</h1><h2>Next</h2>');
    return window.productTest.open(['html']);
  });
  const preview = page.locator('.rw-preview'), frame = page.locator('.html-reader');
  const toolbar = page.getByRole('toolbar');
  const trigger = toolbar.getByRole('button', { name: '文档大纲', exact: true });
  const panel = page.locator('.floating-outline-panel');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.floating-outline-rail, .floating-outline-pin')).toHaveCount(0);
  const reload = (await toolbar.getByRole('button', { name: '刷新预览' }).boundingBox())!;
  expect((await trigger.boundingBox())!.x).toBe(reload.x + reload.width + 2);
  const box = (await preview.boundingBox())!;
  await expect.poll(() => frame.boundingBox()).toEqual(box);
  // This point used to fall inside the collapsed rail.
  await page.mouse.click(box.x + 10, box.y + 22);
  await expect(page.frameLocator('.html-reader').locator('details')).toHaveAttribute('open', '');
  await expect(panel).toBeHidden();
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page.mouse.move(box.x + box.width - 32, box.y + 100);
  await expect(panel).toBeVisible();
  await expect(panel).toHaveCSS('box-shadow', 'none');
  const column = (await page.locator('.floating-outline').boundingBox())!;
  const reduced = (await frame.boundingBox())!;
  expect(column).toEqual({ ...box, width: 208 });
  expect(reduced).toEqual({ ...box, x: box.x + column.width, width: box.width - column.width });
  await page.mouse.click(reduced.x + 10, reduced.y + 22);
  await expect(page.frameLocator('.html-reader').locator('details')).not.toHaveAttribute('open');
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeVisible();
  await trigger.click();
  await expect(panel).toBeHidden();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(await frame.boundingBox()).toEqual(box);
  await trigger.press('ArrowDown');
  await expect(panel.getByRole('button', { name: 'Top', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(panel.getByRole('button', { name: 'Next' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeVisible();
  await trigger.tap();
  await expect(panel).toBeHidden();
  await page.evaluate(() => window.productTest.command('view-outline'));
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();
  await trigger.press('Enter');
  await expect(panel).toBeHidden();
  expect(await frame.boundingBox()).toEqual(box);
});

test.describe('HTML Focus Mode with a mouse', () => {
  test.use({ hasTouch: false });
  test('the idle outline button releases clicks and reappears beside Exit', async ({ page }) => {
    await page.goto('/tests/product-editing/fixture.html');
    await page.waitForFunction(() => !!window.productTest);
    await page.evaluate(() => window.productTest.open(['html']));
    await page.locator('.fullscreen-toggle').click();
    const button = page.locator('.app-shell > .html-outline-toggle');
    const exit = page.locator('.reader-fullscreen-exit');
    await page.mouse.move(100, 100);
    await expect(button).toHaveCSS('pointer-events', 'none');
    await expect(button).toHaveCSS('opacity', '0');
    await exit.hover();
    await expect(button).toHaveCSS('opacity', '1');
    const box = (await button.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual((await exit.boundingBox())!.x);
    await button.click();
    const panel = page.locator('.floating-outline-panel');
    await expect(panel).toBeVisible();
    const frame = (await page.locator('.html-reader').boundingBox())!;
    expect(frame.x).toBeGreaterThanOrEqual((await panel.boundingBox())!.width);
    await button.click();
    await expect(panel).toBeHidden();
    expect(await page.locator('.html-reader').boundingBox()).toEqual(await page.locator('.rw-preview').boundingBox());
  });
});

test('HTML outline fits a narrow split preview and disappears for source or no headings', async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 560 });
  await page.goto('/tests/product-editing/fixture.html');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(() => window.productTest.open(['html']));
  const trigger = page.locator('.rw-toolbar .html-outline-toggle'), panel = page.locator('.floating-outline-panel');
  await expect(trigger).toBeVisible();
  await page.getByRole('button', { name: '双栏', exact: true }).click();
  const preview = (await page.locator('.rw-preview').boundingBox())!;
  const source = await page.locator('.rw-source').boundingBox();
  const frame = page.locator('.html-reader');
  await trigger.click();
  const column = (await page.locator('.floating-outline').boundingBox())!;
  const reduced = (await frame.boundingBox())!;
  expect(column.x).toBe(preview.x);
  expect(column.width).toBeCloseTo(preview.width * 0.32, 0);
  expect(reduced.x).toBeCloseTo(column.x + column.width, 0);
  expect(reduced.width + column.width).toBeCloseTo(preview.width, 0);
  expect(await page.locator('.rw-source').boundingBox()).toEqual(source);
  await trigger.click();
  await expect(panel).toBeHidden();
  expect(await frame.boundingBox()).toEqual(preview);
  await trigger.click();
  await page.getByRole('button', { name: '源文', exact: true }).click();
  await expect(trigger).toHaveCount(0);
  await page.getByRole('button', { name: '预览', exact: true }).click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();
  await page.evaluate(() => {
    window.productTest.update('html', '<p>No headings here</p>');
    return window.productTest.command('reload');
  });
  await expect(page.frameLocator('.html-reader').locator('body')).toContainText('No headings here');
  await expect(trigger).toHaveCount(0);
  await expect(page.locator('.floating-outline')).toHaveCount(0);
  // The renderer briefly caps the frame height during the first paint after reload.
  await expect.poll(() => frame.boundingBox()).toEqual(await page.locator('.rw-preview').boundingBox());
});

test('hover reveals all levels without moving the reader; navigation, dismissal and pinning', async ({ page }) => {
  await start(page);
  const rail = page.locator('.floating-outline-rail'), panel = page.locator('.floating-outline-panel');
  const content = page.locator('.qf-md-preview-content');
  await expect(rail.locator('span')).toHaveCount(3);
  await expect(rail.locator('span').first()).toHaveClass(/current/);
  await expect(panel).toBeHidden();
  const before = (await content.boundingBox())!, box = (await rail.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(before.x);
  await rail.hover();
  await expect(panel).toBeVisible();
  await expect(panel.locator('.outline-item')).toHaveText(['Release', 'Added', 'Changed']);
  await expect(panel.locator('.outline-fold:visible')).toHaveCount(0);
  const changed = panel.getByRole('button', { name: 'Changed', exact: true });
  await changed.hover();
  expect(await content.boundingBox()).toEqual(before);
  await page.mouse.move(800, 550);
  await expect(panel).toBeHidden();
  await rail.hover();
  await changed.click();
  await expect(panel).toBeHidden();
  await expect(rail.locator('span').nth(2)).toHaveClass(/current/);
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

test('the first pin click after a heading or level choice keeps focus until release', async ({ page }) => {
  await start(page);
  const sidebar = page.locator('.sidebar-toggle');
  if (await sidebar.getAttribute('aria-expanded') === 'false') await sidebar.click();
  const rail = page.locator('.floating-outline-rail'), panel = page.locator('.floating-outline-panel');
  const levels = panel.locator('.outline-levels'), pin = panel.locator('.floating-outline-pin');
  await rail.hover();
  await levels.click();
  await page.getByRole('menuitem', { name: '到第 1 级' }).click();
  await expect(levels).toBeFocused();
  await pin.hover();
  await page.mouse.down();
  await expect(levels).toBeFocused();
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await page.mouse.up();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');

  const heading = panel.getByRole('button', { name: 'Release', exact: true });
  await heading.click();
  await pin.hover();
  await page.mouse.down();
  await expect(heading).toBeFocused();
  await page.mouse.up();
  await expect(panel).toBeHidden();
  await expect(rail).toBeFocused();
});

test('a cancelled pin press after changing levels leaves the outline pinned', async ({ page }) => {
  await start(page);
  await page.evaluate(() => window.productTest.command('view-outline'));
  const pin = page.locator('.floating-outline-pin');
  await page.locator('.outline-levels').click();
  await page.getByRole('menuitem', { name: '到第 1 级' }).click();
  await pin.hover();
  await page.mouse.down();
  await page.mouse.move(800, 550);
  await page.mouse.up();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await pin.click();
  await expect(page.locator('.floating-outline-panel')).toBeHidden();
  await page.locator('.floating-outline-rail').press('Enter');
  await pin.press('Enter');
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
});

test('unpinning over the relocated rail does not reopen the outline on a slight mouse move', async ({ page }) => {
  await page.setViewportSize({ width: 1568, height: 900 });
  await page.clock.install();
  await start(page);
  await page.evaluate(() => window.productTest.command('view-outline'));
  const panel = page.locator('.floating-outline-panel'), rail = page.locator('.floating-outline-rail');
  const pin = panel.locator('.floating-outline-pin');
  await panel.getByRole('button', { name: 'Changed', exact: true }).click();
  const box = (await pin.boundingBox())!;
  await pin.click();
  await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2);
  expect(await rail.evaluate(node => node.matches(':hover'))).toBe(true);
  await page.clock.fastForward(200);
  await expect(panel).toBeHidden();
  await page.mouse.move(800, 550);
  await rail.hover();
  await expect(panel).toBeVisible();
});

test('deep Markdown uses the same level picker on hover and when pinned, without folding on scroll', async ({ page }) => {
  const guide = ['# Manual'];
  for (let i = 1; i <= 12; i++) {
    guide.push(`## Chapter ${i}`);
    for (let j = 1; j <= 6; j++) {
      guide.push(`### Section ${i}.${j}`);
      for (let k = 1; k <= 2; k++) {
        guide.push(`#### Topic ${i}.${j}.${k}`);
        for (let n = 1; n <= 2; n++) guide.push(`##### Note ${n}`, '###### Example', '###### Details');
      }
    }
  }
  await start(page, guide.join('\n\n'));
  const rail = page.locator('.floating-outline-rail'), panel = page.locator('.floating-outline-panel');
  const rows = panel.locator('.outline-item'), arrows = panel.locator('.outline-fold:visible');
  const levels = panel.getByRole('button', { name: '显示层级' }), pin = panel.locator('.floating-outline-pin');
  const menu = page.getByRole('menu', { name: '显示层级' });
  await rail.hover();
  await expect(rows).toHaveCount(84);
  await expect(rows.first()).toHaveText('Chapter 1');
  await expect(rows.first()).toHaveAttribute('aria-current', 'location');
  await expect(arrows).toHaveCount(72);
  const box = (await pin.boundingBox())!;
  expect(await levels.boundingBox()).toEqual({ ...box, x: box.x - box.width });
  await levels.click();
  await expect(menu.getByRole('menuitem')).toHaveText(['自动', '到第 1 级', '到第 2 级', '到第 3 级', '到第 4 级', '到第 5 级']);
  await menu.getByRole('menuitem', { name: '到第 1 级' }).click();
  await expect(rows).toHaveCount(12);
  await expect(arrows).toHaveCount(12);
  await pin.click();
  await expect(rail).toBeHidden();
  await expect(rows).toHaveCount(12);
  await levels.click();
  await menu.getByRole('menuitem', { name: '自动' }).click();
  await expect(rows).toHaveCount(84);
  await arrows.first().click();
  await expect(rows).toHaveCount(86);
  await expect(arrows.first()).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('heading', { name: 'Topic 9.3.1', exact: true }).evaluate(node => node.scrollIntoView());
  await expect(panel.locator('.contains-current')).toHaveText('Section 9.3');
  await expect(arrows.first()).toHaveAttribute('aria-expanded', 'true');
  await expect(rows).toHaveCount(86);
  await pin.click();
  await rail.hover();
  await expect(rows).toHaveCount(86);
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
        // The 32px article inset ends at the scrollbar, which may not be an overlay.
        const gutter = await page.locator('.qf-md-preview').evaluate((node: HTMLElement) => node.offsetWidth - node.clientWidth);
        expect(preview.x + preview.width - gutter - body.x - body.width).toBeCloseTo(32, 0);
      }
    }
  }
});

test('keyboard and touch reach the whole outline and reveal the current row on reopen', async ({ page }) => {
  await start(page, Array.from({ length: 90 }, (_, i) => `# Part ${i}\n\n${'Text.\n\n'.repeat(10)}`).join(''));
  const rail = page.locator('.floating-outline-rail'), panel = page.locator('.floating-outline-panel');
  await expect(rail.locator('span')).toHaveCount(40);
  await rail.press('Enter');
  await expect(panel.locator('.outline-item')).toHaveCount(90);
  await expect(panel.locator('.outline-levels, .outline-fold:visible')).toHaveCount(0);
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

for (const pinned of [false, true]) test(`the Markdown ${pinned ? 'pinned outline' : 'rail'} stays in place while returning to a long document`, async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 760 });
  await page.goto('/tests/product-editing/fixture.html?macos-titlebar');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(() => {
    for (const id of ['md', 'other']) {
      window.productTest.update(id, Array.from({ length: 100 }, (_, i) => `# ${id} ${i}\n\n${'Text.\n\n'.repeat(6)}`).join(''));
    }
    return window.productTest.open(['other', 'md']);
  });
  const rail = page.locator('.floating-outline-rail');
  await expect(rail).toBeVisible();
  const preview = page.locator('.qf-md-preview');
  await preview.hover();
  await page.mouse.wheel(0, await preview.evaluate(node => node.scrollHeight * .7));
  await expect(rail.locator('span.current:nth-child(n+21)')).toHaveCount(1);
  if (pinned) await page.evaluate(() => window.productTest.command('view-outline'));
  const outline = page.locator('.floating-outline');
  const position = () => outline.evaluate(node => {
    const { x, y } = node.getBoundingClientRect();
    const rail = node.querySelector('.floating-outline-rail')!;
    return { x, y, mark: [...rail.children].findIndex(mark => mark.classList.contains('current')),
      heading: node.querySelector('[aria-current]')?.textContent, scroll: node.querySelector('.floating-outline-list')!.scrollTop };
  });
  const before = await position();
  if (pinned) expect(before.scroll).toBeGreaterThan(0);
  await page.evaluate(() => window.productTest.app().activate('other'));
  await expect(page.locator('.qf-md-preview h1').first()).toHaveText('other 0');
  await page.waitForFunction(() => !window.productTest.snapshot().pending);
  // Hold the gap between removing the old preview and mounting the new one.
  const hasMarker = await page.evaluate(async () => {
    window.productTest.holdResourceClose(true);
    await window.productTest.app().activate('md');
    return !!document.querySelector('.floating-outline-rail .current');
  });
  expect(hasMarker).toBe(true);
  await expect(page.locator('.qf-md-preview')).toHaveCount(0);
  expect(await position()).toEqual(before);
  await page.evaluate(() => window.productTest.holdResourceClose(false));
  await page.waitForFunction(() => !window.productTest.snapshot().pending);
  expect(await position()).toEqual(before);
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

test('HTML keeps the column open between jumps and PDF still offers its temporary outline', async ({ page }) => {
  await start(page);
  const rail = page.locator('.floating-outline-rail'), panel = page.locator('.floating-outline-panel');
  await page.evaluate(() => {
    window.productTest.update('html', '<h1>Top</h1>' + '<p>Content</p>'.repeat(80) + '<h2>Last</h2>');
    return window.productTest.open(['html']);
  });
  await page.locator('.rw-toolbar .html-outline-toggle').click();
  await panel.getByRole('button', { name: 'Last' }).click();
  await expect.poll(() => page.frameLocator('.html-reader').locator('body').evaluate(() => window.scrollY)).toBeGreaterThan(500);
  await expect(panel.getByRole('button', { name: 'Last' })).toHaveAttribute('aria-current', 'location');
  await panel.getByRole('button', { name: 'Top', exact: true }).click();
  await expect.poll(() => page.frameLocator('.html-reader').locator('body').evaluate(() => window.scrollY)).toBeLessThan(100);
  await expect(panel).toBeVisible();
  await page.locator('.rw-toolbar .html-outline-toggle').click();
  await expect(panel).toBeHidden();
  await page.evaluate(() => window.productTest.open(['pdf']));
  await expect(page.locator('.html-outline-toggle')).toHaveCount(0);
  await rail.hover();
  await expect(panel.getByRole('button', { name: 'Broken bookmark' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Middle' }).click();
  await expect.poll(() => page.locator('.qf-pdf-scroll').evaluate(el => el.scrollTop)).toBeGreaterThan(100);
});
