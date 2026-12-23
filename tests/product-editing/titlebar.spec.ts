import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

async function active(page: Page, id: string) {
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe(id);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
}

async function openFixture(page: Page, query = 'macos-titlebar&share=enabled') {
  await page.goto('/tests/product-editing/fixture.html?' + query);
  await page.waitForFunction(() => !!window.productTest);
}

test('switching files keeps the toolbar steady while a read and disk check settle', async ({ page }) => {
  await openFixture(page, 'macos-titlebar&share=enabled&watch-files&locale=en');
  const notes = await page.evaluate(() => window.productTest.htmlPreviews.notesId);
  await page.evaluate(id => window.productTest.open(['other', id]), notes);
  await active(page, notes);
  await expect.poll(() => page.evaluate(() => window.productTest.watchedId())).toBe(notes);
  const controls = () => page.locator('.share-trigger, .rw-toolbar-end button, .rw-secondary .rw-align-end')
    .evaluateAll(buttons => buttons.filter(button => button.getClientRects().length)
      .map(button => [button.getAttribute('title'), button.getBoundingClientRect().x, getComputedStyle(button).opacity]));
  const before = await controls();
  const status = page.locator('.load-status');
  const diagnostics = page.locator('.toolbar-end button[data-count]');
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.evaluate(() => {
    window.productTest.holdRead('other');
    return window.productTest.app().activate('other');
  });
  await expect.poll(() => page.evaluate(() => window.productTest.watchedId())).toBe('other');
  await page.clock.runFor(100);
  await expect(diagnostics).toBeHidden();
  await expect(status).toHaveCSS('opacity', '0');
  expect(await controls()).toEqual(before);
  await expect(page.locator('.fullscreen-toggle')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Find', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeDisabled();

  await page.clock.runFor(300);
  await expect(diagnostics).toBeHidden();
  await expect(status).toHaveCSS('opacity', '1');
  await expect(status).toContainText('Loading');
  expect((await status.boundingBox())!.y).toBeGreaterThanOrEqual(
    await page.locator('.rw-toolbar').evaluate(bar => bar.getBoundingClientRect().bottom));
  await page.evaluate(() => window.productTest.holdRead(null));
  await page.clock.resume();
  await active(page, 'other');
  await expect(status).toBeHidden();
  await expect(diagnostics).toBeHidden();
  expect(await controls()).toEqual(before);
});

test('disk checks that outlast a switch stay available and errors appear immediately', async ({ page }) => {
  await openFixture(page, 'macos-titlebar&watch-files&locale=en');
  const notes = await page.evaluate(() => window.productTest.htmlPreviews.notesId);
  await page.evaluate(id => window.productTest.open(['other', id]), notes);
  await active(page, notes);
  await page.evaluate(() => window.productTest.app().activate('other'));
  await active(page, 'other');
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.evaluate(id => {
    window.productTest.holdProbe(true);
    return window.productTest.app().activate(id);
  }, notes);
  const diagnostics = page.locator('.toolbar-end button[data-count]');
  await expect.poll(() => page.evaluate(() => window.productTest.watchedId())).toBe(notes);
  await page.clock.runFor(100);
  await expect(diagnostics).toBeHidden();
  await page.clock.runFor(300);
  await expect(diagnostics).toBeVisible();
  await expect(diagnostics).toHaveAttribute('data-severity', 'info');
  await page.evaluate(() => window.productTest.holdProbe(false));
  await expect(diagnostics).toBeHidden();
  await page.evaluate(() => {
    window.productTest.failRead('other');
    return window.productTest.app().activate('other');
  });
  await expect(diagnostics).toHaveAttribute('data-severity', 'error');
  await expect(diagnostics).toBeVisible();
});

test('a pending preview shares the load indicator and cannot leave it on the next file', async ({ page }) => {
  await openFixture(page, 'macos-titlebar&html-scripts');
  const { reportId, notesId } = await page.evaluate(() => {
    const { reportId, notesId } = window.productTest.htmlPreviews;
    window.productTest.update(reportId, '<h1>Report</h1><script>document.title = "Report"</script>');
    window.productTest.htmlPreviews.hold(true);
    return { reportId, notesId };
  });
  await page.evaluate(ids => window.productTest.open(ids), [reportId, notesId]);
  await active(page, notesId);
  await page.evaluate(id => window.productTest.app().activate(id), reportId);
  await expect.poll(() => page.evaluate(() => window.productTest.htmlPreviews.active())).toBe(1);
  await expect(page.locator('.load-status')).toHaveCSS('opacity', '1');
  await expect(page.locator('.rw-preview-status')).toBeHidden();
  await page.evaluate(id => window.productTest.app().activate(id), notesId);
  await page.evaluate(() => window.productTest.htmlPreviews.hold(false));
  await active(page, notesId);
  await expect(page.locator('.load-status')).toBeHidden();
  await expect(page.locator('.rw-preview-status')).toBeHidden();
});

async function settlePanels(page: Page) {
  await page.locator('.app-shell').evaluate(async shell => {
    const animations = shell.getAnimations({ subtree: true }).filter(animation =>
      animation instanceof CSSTransition && ['transform', 'grid-template-columns', 'padding-left'].includes(animation.transitionProperty));
    await Promise.allSettled(animations.map(animation => animation.finished));
  });
}

test('the reading list slides with the reader, and reduced motion skips the transition', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openFixture(page);
  await page.evaluate(() => window.productTest.open(['md']));
  await active(page, 'md');
  await page.evaluate(() => window.productTest.command('view-outline'));
  await expect(page.locator('.floating-outline-panel')).toBeVisible();
  await settlePanels(page);
  const move = () => page.evaluate(() => {
    const panel = document.querySelector('.sidebar')!;
    const toggle = document.querySelector<HTMLButtonElement>('.sidebar-toggle')!;
    const body = document.querySelector('.rw-body')!;
    const measure = () => ({ x: panel.getBoundingClientRect().x, width: body.getBoundingClientRect().width });
    const start = measure();
    toggle.click();
    const transitions = document.querySelector('.app-shell')!.getAnimations({ subtree: true })
      .filter(animation => animation instanceof CSSTransition);
    for (const animation of transitions) {
      animation.pause();
      animation.currentTime = Number(animation.effect!.getTiming().duration) / 2;
    }
    const middle = measure();
    for (const animation of transitions) animation.finish();
    return { start, middle, end: measure() };
  });
  for (let i = 0; i < 2; i++) {
    const { start, middle, end } = await move();
    for (const key of ['x', 'width'] as const) {
      expect(middle[key]).toBeGreaterThan(Math.min(start[key], end[key]));
      expect(middle[key]).toBeLessThan(Math.max(start[key], end[key]));
    }
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { start, middle, end } = await move();
  expect(end).not.toEqual(start);
  expect(middle).toEqual(end);
});

for (const layout of ['macos-titlebar&share', 'share']) {
  test(`${layout} pinned outline stays left of the article below the full editor toolbar`, async ({ page }) => {
    await openFixture(page, layout);
    await page.evaluate(() => window.productTest.open(['md']));
    await active(page, 'md');
    await page.evaluate(() => window.productTest.command('view-outline'));
    await expect(page.locator('.floating-outline-panel')).toBeVisible();
    await settlePanels(page);
    const toolbar = page.locator('.rw-toolbar');
    await expect(toolbar).toHaveCSS('border-bottom-width', '0px');
    for (const width of [1180, 800]) {
      await page.setViewportSize({ width, height: 800 });
      const bar = (await toolbar.boundingBox())!;
      const body = (await page.locator('.rw-body').boundingBox())!;
      const outline = (await page.locator('.floating-outline-panel').boundingBox())!;
      const article = (await page.locator('.qf-md-preview-content').boundingBox())!;
      expect(outline.y).toBeGreaterThanOrEqual(bar.y + bar.height);
      expect(outline.x).toBeGreaterThanOrEqual(body.x);
      expect(outline.x + outline.width).toBeLessThan(article.x);
      expect(body.y).toBeLessThan(bar.y);
      expect(bar.x + bar.width).toBe(body.x + body.width);
    }
  });
}

async function expectToolbarButtons(page: Page) {
  const dark = await page.locator('html').getAttribute('data-theme') === 'dark';
  const accent = dark ? 'rgb(120, 186, 255)' : 'rgb(23, 106, 196)';
  const muted = dark ? 'rgb(173, 173, 178)' : 'rgb(112, 112, 116)';
  for (const [row, size, iconSize, radius] of [['.toolbar', 28, 18, '9px'], ['.rw-toolbar', 26, 16, '8px']] as const) {
    const buttons = await page.locator(`${row} button:visible`).evaluateAll(nodes => nodes.map(node => {
      const icon = node.querySelector('svg');
      const { width, height } = node.getBoundingClientRect();
      const box = icon?.getBoundingClientRect();
      const joined = !!node.closest('.share-split-trigger');
      return { label: node.getAttribute('aria-label') ?? node.textContent ?? '', width, height, dropdown: node.matches('.rw-dropdown'), joined,
        accented: !node.matches('.sidebar-toggle') && node.matches('[aria-pressed=true], [aria-expanded=true]'),
        radius: getComputedStyle(node).borderRadius,
        icon: box && [box.width, box.height], color: getComputedStyle(icon ?? node).color };
    }));
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.color, button.label).toBe(button.accented && button.icon ? accent : muted);
      if (button.joined) {
        expect(button.height, button.label).toBe(28);
      } else {
        expect(button.radius, button.label).toBe(radius);
        expect(button.height, button.label).toBe(size);
      }
      if (button.icon && !button.joined) {
        expect(button.width, button.label).toBe(button.dropdown ? 36 : size);
        expect(button.icon, button.label).toEqual([iconSize, iconSize]);
      }
    }
  }
}

test('macOS titlebar sidebar toggle stays neutral in both themes', async ({ page }) => {
  await openFixture(page);
  await page.evaluate(() => window.productTest.open(['md']));
  await active(page, 'md');
  const toggle = page.locator('.toolbar .sidebar-toggle');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    for (const expanded of ['true', 'false']) {
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', expanded);
      await expectToolbarButtons(page);
    }
  }
});

test('macOS outline shares the document surface below the full title bar in both themes', async ({ page }) => {
  await openFixture(page, 'macos-titlebar&share=enabled&locale=en');
  await page.evaluate(() => window.productTest.open(['md']));
  await active(page, 'md');
  const toggle = page.locator('.floating-outline-pin');
  const rail = page.locator('.floating-outline-rail');
  const panel = page.locator('.floating-outline-panel');
  const toolbar = page.locator('.rw-toolbar');
  const current = panel.locator('[aria-current]');
  await rail.hover();
  await toggle.click();
  await expect(current).toBeVisible();
  await expect(panel.locator('header')).toHaveCount(0);
  await expect(page.locator('.floating-outline')).toHaveAccessibleName('Document outline');
  await page.mouse.move(0, 0);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expectToolbarButtons(page);
    const open = await toolbar.boundingBox();
    await expect(panel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(panel).toHaveCSS('border-inline-start-width', '0px');
    expect(await current.evaluate(node => getComputedStyle(node, '::before').backgroundColor)).toBe(colorScheme === 'light' ? 'rgb(235, 119, 13)' : 'rgb(255, 180, 92)');
    const bar = (await toolbar.boundingBox())!;
    expect((await panel.boundingBox())!.y).toBeGreaterThan(bar.y + bar.height);
    await toggle.click();
    await expect(panel).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(await toolbar.boundingBox()).toEqual(open);
    await page.mouse.move(0, 0);
    await expectToolbarButtons(page);
    await rail.hover();
    await toggle.click();
    await expect(panel).toBeVisible();
  }
});

test('outline keeps the same row spacing, weight and indentation when pinned', async ({ page }) => {
  await openFixture(page);
  await page.evaluate(() => {
    window.productTest.update('md', '# Intro\n\n## 章节\n\n### Details\n\n## Notes');
    return window.productTest.open(['other', 'md']);
  });
  await active(page, 'md');
  await settlePanels(page);
  await page.locator('.floating-outline-rail').hover();
  const rows = page.locator('.floating-outline-list button');
  await expect(rows).toHaveText(['Intro', '章节', 'Details', 'Notes']);
  const styles = () => rows.evaluateAll(nodes => nodes.map(node => {
    const { height, fontSize, fontWeight, paddingInlineStart } = getComputedStyle(node);
    return { height, fontSize, fontWeight, paddingInlineStart };
  }));
  const floating = await styles();
  expect(floating.map(row => row.paddingInlineStart)).toEqual(['28px', '40px', '52px', '40px']);
  await page.locator('.floating-outline-pin').click();
  expect(await styles()).toEqual(floating);
});

async function expectDocumentStart(page: Page, pane: 'preview' | 'source') {
  const scroller = page.locator(pane === 'preview' ? '.qf-md-preview' : '.rw-source .cm-scroller');
  const position = await scroller.evaluate(async node => {
    // Let the editor measure the new pane and split scrolling synchronize.
    for (let i = 0; i < 5; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    const toolbar = document.querySelector('.rw-toolbar')!.getBoundingClientRect();
    const first = node.querySelector('.qf-md-preview-content > :first-child, .cm-line')!;
    const frame = node.closest('.rw-source, .rw-preview')!.getBoundingClientRect();
    const numbers = node.querySelector('.cm-lineNumbers');
    return {
      scroll: node.scrollTop, gap: first.getBoundingClientRect().top - toolbar.bottom,
      scrollbarInset: frame.right - node.getBoundingClientRect().right,
      numberInset: numbers && numbers.getBoundingClientRect().left - frame.left,
      toggleBottom: document.querySelector('.sidebar-toggle')!.getBoundingClientRect().bottom - toolbar.bottom,
    };
  });
  expect(position.scroll).toBe(0);
  expect(position.gap).toBeGreaterThanOrEqual(pane === 'preview' ? 12 + 16 : 12); // clear the fade in both panes
  expect(position.scrollbarInset).toBe(0);
  if (pane === 'source') {
    expect(position.numberInset).toBe(8);
    expect(position.toggleBottom).toBeLessThanOrEqual(0);
  }
}

test('text and code align line one and its number with the first sidebar heading', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openFixture(page, 'macos-titlebar&locale=en');
  await page.evaluate(() => window.productTest.open(['plain', 'code']));
  await active(page, 'code');
  const heading = page.locator('.document-list h2:visible').first();
  const firstLine = page.locator('.rw-source .cm-line').first();
  const number = page.locator('.cm-lineNumbers .cm-gutterElement:visible').first();
  const checkAlignment = async (label: string) => {
    await expect(heading).toHaveText(label);
    await expect(number).toHaveText('1');
    for (const width of [1180, 680]) {
      await page.setViewportSize({ width, height: 700 });
      const [row, line, gutter] = await Promise.all([heading, firstLine, number].map(locator => locator.boundingBox()));
      const center = row!.y + row!.height / 2;
      for (const box of [line!, gutter!]) expect(Math.abs(box.y + box.height / 2 - center)).toBeLessThan(1);
    }
  };
  await checkAlignment('Recently opened');
  await page.evaluate(() => window.productTest.app().pin('code'));
  await page.evaluate(() => window.productTest.app().activate('plain'));
  await active(page, 'plain');
  await checkAlignment('Pinned');
});

test('Markdown, code and plain text show through both bars after scrolling', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await openFixture(page);
  for (const id of ['md', 'code', 'plain']) {
    await page.evaluate(id => window.productTest.update(id, id === 'md'
      ? '# Start\n\n' + 'Reading paragraph.\n\n'.repeat(160)
      : '12345\n'.repeat(200)), id);
    await page.evaluate(id => window.productTest.open([id]), id);
    await active(page, id);
    await expectDocumentStart(page, id === 'md' ? 'preview' : 'source');
    const scroller = page.locator(id === 'md' ? '.qf-md-preview' : '.rw-source .cm-scroller');
    await scroller.evaluate(node => {
      const content = node.querySelector<HTMLElement>('.qf-md-preview-content, .cm-content')!;
      content.style.background = 'black';
      // The sampled column can cross a glyph as paragraph spacing changes.
      content.style.color = 'black';
      node.scrollTop = 500;
    });
    await expect.poll(() => scroller.evaluate(node => node.scrollTop)).toBeGreaterThan(300);
    await checkToolbarFade(page);
    await scroller.evaluate(node => { node.scrollTop = 0; });
    await expectDocumentStart(page, id === 'md' ? 'preview' : 'source');
  }
});

async function checkToolbarFade(page: Page) {
  const bar = (await page.locator('.rw-toolbar').boundingBox())!;
  const bottom = bar.y + bar.height;

  // A black document under the light surface makes the red channel a direct
  // measure of background opacity. Sample a column clear of buttons and text.
  const strip = await page.screenshot({ scale: 'css', clip: { x: bar.x + 300, y: 0, width: 1, height: bottom + 20 } });
  const alpha = await page.evaluate(async png => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    return Array.from({ length: image.height }, (_, y) => ctx.getImageData(0, y, 1, 1).data[0] / 255);
  }, strip.toString('base64'));
  expect(alpha[20]).toBeCloseTo(.95, 2);
  expect(alpha[bar.y]).toBeCloseTo(.95, 2);
  expect(alpha[bar.y + 20]).toBeLessThan(.95);
  expect(alpha[bar.y + 20]).toBeGreaterThan(.85);
  expect(alpha[bottom]).toBeLessThan(alpha[bar.y + 20]);
  expect(alpha[bottom + 5]).toBeGreaterThan(0);
  expect(alpha[bottom + 16]).toBe(0);
}

function contextMenuPrevented(node: Element) {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
  node.dispatchEvent(event);
  return event.defaultPrevented;
}

test('HTML and PDF backgrounds suppress WebView menus without disabling source editing menus', async ({ page }) => {
  await openFixture(page);
  await page.evaluate(() => window.productTest.open(['html']));
  await active(page, 'html');
  expect(await page.frameLocator('.html-reader').locator('body').evaluate(contextMenuPrevented)).toBe(true);
  await page.evaluate(() => window.productTest.open(['pdf']));
  await active(page, 'pdf');
  expect(await page.locator('.qf-pdf-scroll').evaluate(contextMenuPrevented)).toBe(true);
  await page.evaluate(() => window.productTest.open(['plain']));
  await active(page, 'plain');
  expect(await page.locator('.cm-content .cm-line').first().evaluate(contextMenuPrevented)).toBe(false);
});

test('title menu dismisses outside and reports clipboard errors without revealing the file', async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openFixture(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('Unavailable'); } } });
    return window.productTest.open(['md']);
  });
  await active(page, 'md');
  const folder = page.locator('.document-title .filename-text .path-prefix');
  const menu = page.getByRole('menu');
  await folder.click({ button: 'right' });
  await expect(menu.getByRole('menuitem')).toHaveText(['复制文件路径', '在 Finder 中显示']);
  await page.screenshot({ path: testInfo.outputPath('title-menu-dark.png'), clip: { x: 320, y: 0, width: 600, height: 144 } });
  await page.locator('.qf-md-preview').click();
  await expect(menu).toHaveCount(0);
  await folder.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: '复制文件路径' }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.rw-feedback')).toHaveText('无法复制文件路径。');
  expect(await page.evaluate(() => window.productTest.counts().revealed)).toEqual([]);
});

for (const layout of ['macos-titlebar', 'standard']) {
  test(`${layout} title menu copies the complete path and reveals the current file`, async ({ page }, testInfo) => {
    await openFixture(page, `${layout}&locale=en`);
    const title = page.locator('.document-title .path-label');
    const menu = page.getByRole('menu');
    await page.locator('.toolbar').click({ button: 'right' });
    await expect(menu).toHaveCount(0);
    await page.evaluate(() => window.productTest.open(['md']));
    await active(page, 'md');
    const path = '/Users/demo/工作资料/Project A/notes final.md';
    await page.evaluate(async displayPath => {
      const app = window.productTest.app();
      const entry = app.getSnapshot().documents.find(doc => doc.id === 'md')!;
      await app.acceptBatch({ successes: [{ inputIndex: 0, document: { ...entry, fileRef: entry.fileRef!, displayPath } }], failures: [] });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { document.body.dataset.copied = text; } } });
    }, path);
    const name = title.locator('.filename-text .path-basename');
    await expect(title.locator('.filename-text .path-prefix')).toHaveAttribute('data-marker', '…');
    await name.click({ button: 'right' });
    const items = menu.getByRole('menuitem');
    await expect(items).toHaveText(['Copy File Path', 'Reveal in Finder']);
    await expect(items.locator('svg[aria-hidden=true]')).toHaveCount(2);
    await expect(page.locator('body')).not.toHaveAttribute('data-copied');
    expect((await menu.boundingBox())!.y).toBeGreaterThanOrEqual(await title.evaluate(node => node.getBoundingClientRect().bottom));
    await page.screenshot({ path: testInfo.outputPath('title-menu.png'), clip: { x: 320, y: 0, width: 600, height: 144 } });
    await items.first().click();
    await expect(page.locator('body')).toHaveAttribute('data-copied', path);
    await expect(menu).toHaveCount(0);

    await page.locator('.header-type').click({ button: 'right' });
    await items.last().click();
    await expect(menu).toHaveCount(0);
    expect(await page.evaluate(() => window.productTest.counts().revealed)).toEqual([{ documentId: 'md', registrationId: 'reg-md-0' }]);

    await title.press('Shift+F10');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(items.last()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(title).toBeFocused();
    await expect(menu).toHaveCount(0);
    await name.click({ button: 'right' });
    await expect(menu).toBeVisible();
    await page.evaluate(() => window.productTest.open(['other']));
    await active(page, 'other');
    await expect(menu).toHaveCount(0);
  });

  test(`${layout} suppresses WebView menus on bars and blank areas but keeps the file menu`, async ({ page }) => {
    await openFixture(page, layout);
    await expect(page.locator('.empty-state')).toBeVisible();
    expect(await page.locator('.empty-state').evaluate(contextMenuPrevented)).toBe(true);
    await page.evaluate(() => window.productTest.open(['md']));
    await active(page, 'md');
    await page.locator('.sidebar-toggle').click();
    await page.evaluate(() => window.productTest.command('view-outline'));
    await expect(page.locator('.floating-outline-panel')).toBeVisible();
    await settlePanels(page);
    for (const selector of [
      '#app', '.toolbar', '.document-title', '.rw-toolbar .fullscreen-toggle', '.rw-toolbar', '.rw-modes button:first-child',
      '.sidebar-separator', '.floating-outline-list', '.floating-outline-pin',
    ]) {
      expect(await page.locator(selector).evaluate(contextMenuPrevented), selector).toBe(true);
    }
    await expect(page.getByRole('menu')).toHaveCount(0);
    expect(await page.getByRole('searchbox').evaluate(contextMenuPrevented)).toBe(false);

    const clicks = await page.evaluateHandle(() => {
      const results: boolean[] = [];
      window.addEventListener('contextmenu', event => results.push(event.defaultPrevented));
      return results;
    });
    for (const selector of ['.document-list', '.qf-md-preview', '.floating-outline-panel']) {
      const { x, y, width, height } = (await page.locator(selector).boundingBox())!;
      const offsets = selector === '.qf-md-preview' ? [20, width - 20] : [width / 2];
      for (const offset of offsets) await page.mouse.click(x + offset, y + height / 2, { button: 'right' });
    }
    expect(await clicks.jsonValue()).toEqual([true, true, true, true]);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.locator('.doc-activate').click({ button: 'right' });
    await expect(page.getByRole('menu')).toBeVisible();
  });

  test(`${layout} leaves the title blank when no file is open`, async ({ page }) => {
    await openFixture(page, layout);
    const title = page.locator('.document-title .filename-text');
    await expect(title).toHaveText('');
    await page.evaluate(() => window.productTest.open(['md']));
    await active(page, 'md');
    await expect(title).toHaveText('/fixtures/md');
    await page.evaluate(() => window.productTest.app().close('md'));
    await expect(title).toHaveText('');
  });

  test(`${layout} Markdown keeps the first line below the fade and scrollbars at pane edges across modes`, async ({ page }) => {
    await openFixture(page, `${layout}&locale=en`);
    const toolbar = page.locator('.rw-toolbar');
    for (const [id, width, start] of [['md', 1180, ''], ['other', 820, '\n\n']] as const) {
      await page.setViewportSize({ width, height: 700 });
      await page.evaluate(({ id, start }) => {
        window.productTest.update(id, start + '# First line\n\n' + 'Reading paragraph.\n\n'.repeat(160));
        return window.productTest.open([id]);
      }, { id, start });
      await active(page, id);
      await expectDocumentStart(page, 'preview');
      await toolbar.getByRole('button', { name: 'Split view' }).click();
      await expectDocumentStart(page, 'source');
      await expectDocumentStart(page, 'preview');
      await toolbar.getByRole('button', { name: 'Source', exact: true }).click();
      await expectDocumentStart(page, 'source');
    }
  });

  test(`${layout} only overlays the toolbar for Markdown, plain text and code`, async ({ page }) => {
    await openFixture(page, `${layout}&locale=en`);
    const toolbar = page.locator('.rw-toolbar');
    for (const id of ['md', 'html', 'plain', 'pdf', 'code']) {
      await page.evaluate(id => window.productTest.open([id]), id);
      await active(page, id);
      const bar = (await toolbar.boundingBox())!;
      const body = (await page.locator('.rw-body').boundingBox())!;
      const background = await toolbar.evaluate(node => getComputedStyle(node, '::before').backgroundImage);
      if (id === 'html' || id === 'pdf') {
        expect(background).toBe('none');
        await expect(toolbar).toHaveCSS('background-color', await page.locator('.workspace').evaluate(node => getComputedStyle(node).backgroundColor));
        expect(body.y).toBe(bar.y + bar.height);
        const preview = page.locator(id === 'html' ? '.html-reader' : '.qf-pdf-scroll');
        expect((await preview.boundingBox())!.y).toBe(body.y);
        if (id === 'html') {
          await toolbar.getByRole('button', { name: 'Split view' }).click();
          expect((await page.locator('.rw-source').boundingBox())!.y).toBe(body.y);
          expect((await preview.boundingBox())!.y).toBe(body.y);
        }
      } else {
        expect(background).toContain('linear-gradient');
        expect(body.y).toBeLessThan(bar.y);
      }
    }
  });

  test(`${layout} separates file actions from the document toolbar`, async ({ page }) => {
    await openFixture(page, `${layout}&share=enabled&locale=en`);
    const actions = page.locator('.toolbar .toolbar-end');
    const content = page.locator('.rw-toolbar');
    await expect(actions.locator('.outline-toggle, .fullscreen-toggle').filter({ visible: true })).toHaveCount(0);
    for (const id of ['md', 'pdf', 'other']) {
      await page.evaluate(id => window.productTest.open([id]), id);
      await active(page, id);
      await expect(actions.getByRole('button', { name: 'Share with', exact: true })).toBeVisible();
      await expect(actions.getByRole('button', { name: /Finder|Document outline|Fullscreen/ })).toHaveCount(0);
      await expect(content.getByRole('button', { name: 'Enter Focus Mode', exact: true })).toBeVisible();
      await expect(content.getByRole('button', { name: 'Find', exact: true })).toBeVisible();
      await expect(actions.getByRole('button', { name: 'Version history' })).toBeVisible({ visible: id !== 'other' });
      await expectToolbarButtons(page);
      await expect(content.locator('.rw-file-actions, .outline-toggle')).toHaveCount(0);
      await expect(actions.or(content).getByRole('button', { name: /^(Reload|Save)/, includeHidden: true })).toHaveCount(0);
    }
    await page.evaluate(() => window.productTest.update('other', '# Reloaded content'));
    await page.evaluate(() => window.productTest.command('reload'));
    await expect(page.locator('.qf-md-preview-content')).toContainText('Reloaded content');
  });
}

async function expectEditorGroups(page: Page, groups: string[][]) {
  const toolbar = page.locator('.rw-toolbar');
  const buttons = toolbar.locator('.rw-secondary button:visible:not(.rw-align-end)');
  const labels = groups.flat();
  await expect.poll(() => buttons.evaluateAll(nodes => nodes.map(node => node.ariaLabel))).toEqual(labels);
  const gaps = await buttons.evaluateAll(nodes => nodes.slice(1).map((node, index) =>
    node.getBoundingClientRect().left - nodes[index].getBoundingClientRect().right));
  expect(gaps).toEqual(groups.flatMap(group => group.map((_, index) => index ? 2 : 8)).slice(1));
  if (!labels.includes('Wrap Lines')) return;
  const wrap = await toolbar.getByRole('button', { name: 'Wrap Lines', exact: true }).boundingBox();
  const copy = await toolbar.getByRole('button', { name: 'Copy', exact: true }).boundingBox();
  expect(copy!.x - wrap!.x - wrap!.width).toBeGreaterThanOrEqual(2);
}

const historyTools = ['Undo', 'Redo'];
const indentTools = ['Decrease Indent', 'Increase Indent'];
const markdownGroups = [historyTools, ['Heading Level', 'Lists', ...indentTools], ['Bold', 'Italic'], ['Insert'], ['Wrap Lines']];

test('document zoom ends the left tool group and leaves Copy beside Find', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openFixture(page, 'macos-titlebar&share=enabled&locale=en');
  const toolbar = page.locator('.rw-toolbar');
  for (const id of ['md', 'html', 'plain', 'code']) {
    await page.evaluate(id => window.productTest.open([id]), id);
    await active(page, id);
    await page.keyboard.press('Meta+=');
    const zoom = toolbar.locator('.rw-zoom');
    await expect(zoom).toBeVisible();
    if (id === 'md' || id === 'html') {
      const last = (await toolbar.getByRole('button', { name: id === 'md' ? 'Preview' : 'Document outline', exact: true }).boundingBox())!;
      expect((await zoom.boundingBox())!.x - last.x - last.width).toBe(id === 'md' ? 14 : 8);
      await toolbar.getByRole('button', { name: 'Source', exact: true }).click();
    }
    const previous = (await toolbar.getByRole('button', { name: id === 'html' ? 'Insert' : 'Wrap Lines', exact: true }).boundingBox())!;
    expect((await zoom.boundingBox())!.x - previous.x - previous.width).toBe(8);
    const copy = (await toolbar.getByRole('button', { name: 'Copy', exact: true }).boundingBox())!;
    const find = (await toolbar.getByRole('button', { name: 'Find', exact: true }).boundingBox())!;
    expect(find.x - copy.x - copy.width).toBe(4);
  }
});

test('HTML and plain text share indentation order and only show the relevant groups', async ({ page }) => {
  await openFixture(page, 'macos-titlebar&locale=en');
  await page.evaluate(() => window.productTest.open(['html']));
  await active(page, 'html');
  await page.locator('.rw-toolbar').getByRole('button', { name: 'Source', exact: true }).click();
  await expectEditorGroups(page, [historyTools, ['Format Source'], indentTools, ['Insert']]);
  await page.evaluate(() => window.productTest.open(['plain']));
  await active(page, 'plain');
  await expectEditorGroups(page, [historyTools, indentTools, ['Wrap Lines']]);
});

test('code tools keep Format Source directly accessible ahead of indentation', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 560 });
  await openFixture(page, 'macos-titlebar&locale=en');
  await page.evaluate(() => window.productTest.open(['code']));
  await active(page, 'code');
  await page.locator('.sidebar-toggle').click();
  await page.locator('.sidebar-separator').press('End');
  await expect(page.locator('.sidebar')).toHaveCSS('width', '420px');
  await expectEditorGroups(page, [historyTools, ['Format Source'], indentTools, ['Wrap Lines']]);
  await expectToolbarButtons(page);
  await page.getByRole('button', { name: 'Format Source' }).click();
  await expect(page.locator('.cm-content')).toContainText('"value": 1');
});

for (const [layout, frame] of [['macos-titlebar', 8], ['standard', 0]] as const) {
  test(`${layout} keeps all tools visible without overwriting the preferred sidebar width`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 800, height: 560 });
    await openFixture(page, `${layout}&locale=en`);
    await page.evaluate(() => window.productTest.open(['md']));
    await active(page, 'md');
    const toolbar = page.locator('.rw-toolbar');
    const sidebar = page.locator('.sidebar');
    const divider = page.locator('.sidebar-separator');
    await page.locator('.sidebar-toggle').click();
    await divider.press('End');
    await expect(sidebar).toHaveCSS('width', '420px');
    for (const name of ['Source', 'Split view']) {
      await toolbar.getByRole('button', { name, exact: true }).click();
      await expect(sidebar).toHaveCSS('width', `${250 - frame}px`);
      await expect(divider).toHaveAttribute('aria-valuemax', String(250 - frame));
      await expect(toolbar).toHaveCSS('width', '550px');
      await expectEditorGroups(page, markdownGroups);
      expect(await toolbar.locator('.rw-secondary').evaluate(strip => strip.scrollWidth - strip.clientWidth)).toBe(0);
      await page.keyboard.press('Meta+=');
      await expect(toolbar.locator('.rw-zoom')).toBeVisible();
      await expect(toolbar).toHaveCSS('width', '550px');
      expect(await toolbar.locator('.rw-secondary').evaluate(strip => strip.scrollWidth - strip.clientWidth)).toBe(0);
      await page.keyboard.press('Meta+0');
      await toolbar.getByRole('button', { name: 'Preview', exact: true }).click();
      await expect(sidebar).toHaveCSS('width', '420px');
    }
    await toolbar.getByRole('button', { name: 'Source', exact: true }).click();
    await page.setViewportSize({ width: 970 + frame, height: 560 });
    await expect(sidebar).toHaveCSS('width', '420px');
    await page.setViewportSize({ width: 800, height: 560 });
    await expect(sidebar).toHaveCSS('width', `${250 - frame}px`);
    const edgeGaps = () => toolbar.evaluate(row => {
      const bounds = row.getBoundingClientRect();
      const buttons = [...row.querySelectorAll('button')].map(button => button.getBoundingClientRect()).filter(rect => rect.width);
      return [Math.min(...buttons.map(rect => rect.left)) - bounds.left, bounds.right - Math.max(...buttons.map(rect => rect.right))];
    });
    await expect.poll(edgeGaps).toEqual([13, 13]);

    await page.evaluate(() => window.productTest.open(['html']));
    await active(page, 'html');
    await toolbar.getByRole('button', { name: 'Source', exact: true }).click();
    await page.keyboard.press('Meta+=');
    await expect(toolbar.locator('.rw-zoom')).toBeVisible();
    await expect(sidebar).toHaveCSS('width', '420px');
    expect(await toolbar.locator('.rw-secondary').evaluate(strip => strip.scrollWidth - strip.clientWidth)).toBe(0);

    await page.evaluate(() => window.productTest.open(['pdf']));
    await active(page, 'pdf');
    await expect(toolbar.getByRole('button', { name: 'Next Page' })).toBeEnabled();
    await page.evaluate(() => window.productTest.app().editing!.workspace.setPreviewStatus({
      documentId: 'pdf', page: 1000, pageCount: 1000, zoomPercent: 100, zoomMode: 'fit-width',
    }));
    await expect(toolbar.locator('.rw-page-button')).toHaveText('1000 / 1000');
    await expect(sidebar).toHaveCSS('width', `${390 - frame}px`);
    await expect(toolbar).toHaveCSS('width', '410px');
    await expect.poll(edgeGaps).toEqual([13, 13]);
    await expect(toolbar.locator('.rw-secondary button:visible')).toHaveCount(6);
    await expect(toolbar.getByRole('button', { name: 'Copy', exact: true })).toBeInViewport({ ratio: 1 });
    expect(await toolbar.locator('.rw-secondary').evaluate(strip => strip.scrollWidth - strip.clientWidth)).toBe(0);
    expect(await page.evaluate(() => window.productTest.snapshot().layout.sidebarWidth)).toBe(420);
  });
}

test('Markdown adapts tools by mode, preserves their order and keeps shortcuts', async ({ page }) => {
  await openFixture(page, 'macos-titlebar&share=enabled&locale=en');
  await page.evaluate(() => window.productTest.open(['md']));
  await active(page, 'md');
  const toolbar = page.locator('.rw-toolbar');
  expect(await toolbar.locator('.rw-modes button').evaluateAll(nodes => nodes.map(node => node.ariaLabel))).toEqual(['Source', 'Split view', 'Preview']);
  for (const width of [1180, 800]) {
    await page.setViewportSize({ width, height: 560 });
    if (width === 800) {
      await page.locator('.sidebar-toggle').click();
      await settlePanels(page);
    }
    for (const name of ['Preview', 'Split view', 'Source']) {
      const mode = toolbar.getByRole('button', { name, exact: true });
      await mode.click();
      await expect(mode).toHaveAttribute('aria-pressed', 'true');
      await expectToolbarButtons(page);
      await expectEditorGroups(page, name === 'Preview' ? [] : markdownGroups);
      await expect(toolbar.locator('.rw-secondary').getByRole('button', { name: 'Copy', exact: true })).toBeInViewport({ ratio: 1 });
      await expect.poll(() => toolbar.locator('.rw-secondary').evaluate(strip => strip.scrollWidth - strip.clientWidth)).toBe(0);
    }
  }
  const editor = page.locator('.rw-source .cm-content');
  await editor.focus();
  const modifier = await page.evaluate(() => navigator.platform.startsWith('Mac') ? 'Meta' : 'Control');
  await page.keyboard.press(`${modifier}+Shift+Digit9`);
  await expect(editor).toContainText('- [ ]');
  await expect(page.locator('.save-status')).toBeVisible();
  await expect(page.locator('.rw-toolbar-end .fullscreen-toggle')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press(`${modifier}+Shift+Digit9`);
  await expect(editor).not.toContainText('- [ ]');
});

test('macOS Command-K focuses sidebar search from source and the keycap follows the placeholder', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
  await openFixture(page, 'macos-titlebar&locale=en');
  await page.evaluate(() => window.productTest.open(['other', 'md']));
  await active(page, 'md');
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  const editor = page.locator('.rw-source .cm-content');
  const search = page.getByRole('searchbox', { name: 'Search files', exact: true });
  const shortcut = page.locator('.list-search-slot kbd');
  const clear = page.getByRole('button', { name: 'Clear Search' });
  await expect(search).toHaveAttribute('aria-keyshortcuts', 'Meta+K');
  await expect(shortcut).toHaveText('⌘K');
  await expect(shortcut).toBeVisible();
  await editor.focus();
  await page.keyboard.press('Meta+k');
  await expect(search).toBeFocused();
  await expect(shortcut).toBeVisible();
  await expect(page.locator('.rw-popover[role=dialog]')).toBeHidden();
  await search.fill('notes');
  await expect(shortcut).toBeHidden();
  await clear.click();
  await expect(shortcut).toBeVisible();
  await expect(clear).toBeHidden();
  await editor.focus();
  await page.keyboard.press('Meta+Alt+k');
  await expect(page.locator('.rw-popover[role=dialog] input').first()).toBeFocused();
});

test('sidebar filenames match the search field weight and its English placeholder uses sentence case', async ({ page }) => {
  await openFixture(page, 'macos-titlebar&locale=en');
  await page.evaluate(() => window.productTest.open(['other', 'md']));
  await active(page, 'md');
  const search = page.locator('.list-search-slot input');
  await expect(search).toHaveAttribute('placeholder', 'Search files');
  const weight = await search.evaluate(input => getComputedStyle(input).fontWeight);
  await expect(page.locator('.doc-row.active .filename-text')).toHaveCSS('font-weight', weight);
  await expect(page.locator('.doc-row:not(.active) .filename-text')).toHaveCSS('font-weight', weight);
});

test('macOS sidebar search aligns with the editor toolbar, headings and selected row as the sidebar resizes', async ({ page }) => {
  await openFixture(page, 'macos-titlebar&locale=en');
  await page.evaluate(() => window.productTest.open(['plain', 'code', 'other', 'md']));
  await active(page, 'md');
  await page.evaluate(() => window.productTest.app().pin('other'));
  await settlePanels(page);
  await expect(page.locator('.list-search-slot input')).toHaveCSS('border-radius', '10px');
  await expect(page.locator('.doc-row.active')).toHaveCSS('border-radius', '10px');
  const row = page.locator('.doc-row:not(.active)').first();
  await row.hover();
  await expect(row).toHaveCSS('border-radius', '10px');
  const checkGaps = async () => {
    const { gap, search, row, textStart, headings, searchCenter, iconCenters } = await page.evaluate(() => {
      const list = document.querySelector<HTMLElement>('.document-list')!;
      const input = document.querySelector<HTMLInputElement>('.list-search-slot input:placeholder-shown')!;
      const centerY = (node: Element) => {
        const box = node.getBoundingClientRect();
        return box.top + box.height / 2;
      };
      const iconCenters = Array.from(document.querySelectorAll('.rw-toolbar button svg')).filter(el => el.getClientRects().length).map(centerY);
      const style = getComputedStyle(input);
      const textStart = input.getBoundingClientRect().left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
      const headings = Array.from(list.querySelectorAll('h2'), heading => {
        const range = document.createRange();
        range.selectNodeContents(heading);
        return range.getBoundingClientRect().left;
      });
      const edge = document.querySelector('.workspace')!.getBoundingClientRect().left;
      const gaps = (selector: string) => {
        const box = document.querySelector(selector)!.getBoundingClientRect();
        return [box.left, edge - box.right];
      };
      return { textStart, headings, searchCenter: centerY(input), iconCenters, gap: 10 + (list.offsetWidth - list.clientWidth) / 2,
        search: gaps('.list-search-slot input'), row: gaps('.doc-row.active') };
    });
    expect(iconCenters.length).toBeGreaterThan(0);
    for (const center of iconCenters) expect(center).toBe(searchCenter);
    expect(headings).toEqual([textStart, textStart]);
    expect(search).toEqual([gap, gap]);
    expect(row).toEqual(search);
  };
  await checkGaps();
  await page.setViewportSize({ width: 1180, height: 220 });
  expect(await page.locator('.document-list').evaluate(list => list.scrollHeight > list.clientHeight)).toBe(true);
  for (const key of ['Home', 'End']) {
    await page.locator('.sidebar-separator').press(key);
    await checkGaps();
  }
});

test('macOS titlebar double-click does not request an app-specific width', async ({ page }) => {
  await openFixture(page, 'macos-titlebar&locale=en');
  await page.evaluate(() => window.productTest.open(['md']));
  await active(page, 'md');
  const title = page.locator('.document-title .path-label');
  await expect(title).toHaveCSS('cursor', 'default');
  const width = await page.evaluate(() => window.innerWidth);

  await title.dblclick();
  await expect.poll(() => page.evaluate(() => window.productTest.counts().windowSizes)).toEqual([]);
  expect(await page.evaluate(() => window.innerWidth)).toBe(width);

  await title.dblclick();
  await expect.poll(() => page.evaluate(() => window.productTest.counts().windowSizes)).toEqual([]);
  expect(await page.evaluate(() => window.innerWidth)).toBe(width);
});

test('macOS toolbar stays aligned across sidebar changes, narrow windows and fullscreen', async ({ page }) => {
  await openFixture(page);
  const bar = page.locator('.app-shell > .toolbar');
  await expect(bar).toHaveAttribute('data-tauri-drag-region', '');
  await expect(bar.locator('.path-label')).toHaveAttribute('data-tauri-drag-region', 'deep');
  await expect(page.locator('.brand,.sidebar-toggle-slot')).toHaveCount(0);
  await expect(bar.locator('.file-back,.file-forward')).toHaveCount(2);
  await expect(bar.locator('.file-back')).toBeDisabled();
  await expect(bar.locator('.file-forward')).toBeDisabled();
  await page.evaluate(() => window.productTest.open(['md']));
  await active(page, 'md');
  const geometry = () => bar.evaluate(node => {
    const box = (selector: string) => node.querySelector(selector)!.getBoundingClientRect();
    const controls = ['.sidebar-toggle', '.file-back', '.file-forward', '.header-type', '.filename-label'].map(box);
    const left = controls.map(rect => rect.left);
    const centers = controls.map(rect => rect.top + rect.height / 2);
    const before = box('.header-type').left - box('.titlebar-controls').right;
    const after = box('.toolbar-end').left - box('.filename-text .path-basename').right;
    const center = (box('.header-type').left + box('.filename-text .path-basename').right) / 2;
    const backInset = box('.file-back').left - node.parentElement!.querySelector('.workspace')!.getBoundingClientRect().left;
    const endInset = node.getBoundingClientRect().right - box('.toolbar-end').right;
    return { left, centers, height: node.getBoundingClientRect().height, end: innerWidth - box('.toolbar-end').right,
      backInset, endInset,
      space: Math.min(before, after), slotOffset: Math.abs(before - after) / 2, windowOffset: Math.abs(center - innerWidth / 2) };
  });
  const initial = await geometry();
  expect(initial.height).toBe(44);
  expect(initial.centers).toEqual([22, 22, 22, 22, 22]);
  expect(initial.end).toBe(12);
  expect(initial.left[0]).toBeGreaterThan(75);
  expect(initial.left).toEqual([...initial.left].sort((a, b) => a - b));
  expect(initial.windowOffset).toBeLessThan(1);
  expect(initial.space).toBeGreaterThan(100);
  expect(await bar.evaluate(node => {
    const slot = node.querySelector('.document-title')!.getBoundingClientRect();
    return [slot.left + 5, slot.right - 5].every(x => document.elementFromPoint(x, slot.top + 10) === node);
  })).toBe(true);
  await expect(page.locator('.sidebar')).toBeHidden();
  await bar.locator('.sidebar-toggle').click();
  await expect(page.locator('.sidebar')).toBeVisible();
  await settlePanels(page);
  const expanded = await geometry();
  expect(expanded.left[0]).toBe(initial.left[0]);
  expect(expanded.centers).toEqual(initial.centers);
  expect(expanded.end).toBe(initial.end);
  const workspace = page.locator('.workspace');
  expect(expanded.backInset).toBe(expanded.endInset);
  expect(expanded.left[1]).toBeGreaterThan(initial.left[1]);
  expect(expanded.left[2] - initial.left[2]).toBe(expanded.left[1] - initial.left[1]);
  expect(expanded.windowOffset).toBeLessThan(1);
  await bar.locator('.sidebar-toggle').click();
  await expect(page.locator('.sidebar')).toBeHidden();
  expect(await geometry()).toEqual(initial);
  expect((await workspace.boundingBox())!.x).toBe(4);
  await page.setViewportSize({ width: 800, height: 560 });
  await page.evaluate(async () => {
    const app = window.productTest.app(), entry = app.getSnapshot().documents.find(item => item.id === 'md')!;
    const displayPath = '/Projects/' + 'folder/'.repeat(30) + 'architecture.md';
    await app.acceptBatch({ successes: [{ inputIndex: 0, document: { ...entry, fileRef: entry.fileRef!, displayName: 'architecture.md', displayPath } }], failures: [] });
  });
  await expect(bar.locator('.filename-text .path-basename')).toHaveText('architecture.md');
  await expect.poll(() => bar.locator('.filename-text').evaluate(label => {
    const prefix = label.firstElementChild!, name = label.lastElementChild!;
    return prefix.getAttribute('data-marker') === '…' && prefix.lastChild?.textContent === '/folder/'
      && name.scrollWidth <= name.clientWidth
      && name.getBoundingClientRect().right <= label.getBoundingClientRect().right + 1;
  })).toBe(true);
  expect((await geometry()).end).toBe(12);
  expect((await geometry()).windowOffset).toBeLessThan(1);
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await bar.locator('.filename-text .path-basename').click({ clickCount: 3 });
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('');
  await expect(bar.locator('.path-label')).toHaveCSS('cursor', 'default');
  await expect(bar.locator('.outline-toggle')).toHaveCount(0);
  await expect(page.locator('.floating-outline-rail')).toBeVisible();
  await bar.locator('.sidebar-toggle').click();
  await settlePanels(page);
  // The title fits between the controls, but would cover the forward
  // button if it remained centered on this narrow window.
  const narrow = await geometry();
  expect(narrow.space).toBeGreaterThan(10);
  expect(narrow.slotOffset).toBeLessThan(1);
  expect(narrow.windowOffset).toBeGreaterThan(10);
  await page.setViewportSize({ width: 1180, height: 560 });
  await expect.poll(async () => (await geometry()).windowOffset).toBeLessThan(1);
  await page.setViewportSize({ width: 800, height: 560 });
  await page.locator('.sidebar-separator').press('End');
  await expect(page.locator('.sidebar')).toHaveCSS('width', '420px');
  await expect.poll(async () => (await geometry()).slotOffset).toBeLessThan(1);
  const widestSidebar = await geometry();
  expect(widestSidebar.backInset).toBe(widestSidebar.endInset);
  expect(widestSidebar.space).toBeGreaterThan(0);
  await expect.poll(() => page.locator('.rw-secondary').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await page.evaluate(() => window.productTest.app().editing!.diagnostics.add({
    documentId: 'md', category: 'system', code: 'TEST', severity: 'warning', message: 'Title bar diagnostic',
  }));
  const diagnostics = bar.locator('.toolbar-end button[data-count]');
  await expectToolbarButtons(page);
  await diagnostics.click();
  await expect(page.locator('.rw-diagnostics')).toContainText('Title bar diagnostic');
  await page.keyboard.press('Escape');
  await expect(diagnostics).toBeFocused();
  for (const button of await bar.locator('.toolbar-end button:visible').all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
    const rect = (await button.boundingBox())!;
    expect(rect.y + rect.height / 2).toBe(22);
  }
  await page.evaluate(() => window.productTest.command('view-outline'));
  const panel = page.locator('.floating-outline-panel');
  await expect(panel).toBeVisible();
  const pinned = (await panel.boundingBox())!;
  expect(pinned.x + pinned.width).toBeLessThan((await page.locator('.qf-md-preview-content').boundingBox())!.x);
  await page.keyboard.press('Escape');
  await expect(panel).toBeVisible();
  await bar.locator('.share-trigger-menu').click();
  await expect(page.locator('.share-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('.rw-toolbar .fullscreen-toggle').click();
  await expect(bar).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(workspace).toHaveCSS('border-bottom-left-radius', '0px');
  expect((await workspace.boundingBox())!.width).toBe(800);
  const focusOutline = (await panel.boundingBox())!;
  expect((await page.locator('.qf-md-preview-content').boundingBox())!.x).toBeGreaterThan(focusOutline.x + focusOutline.width);
  await page.locator('.reader-fullscreen-exit').click();
  await expect(panel).toBeVisible();
  await expect(bar).toBeVisible();
});

test('macOS sidebar toggle moves into the traffic-light space in native fullscreen', async ({ page }) => {
  await openFixture(page, 'macos-titlebar');
  await page.evaluate(() => window.productTest.open(['md']));
  await active(page, 'md');
  const toggle = page.locator('.sidebar-toggle');
  const shell = page.locator('.app-shell');
  const shellX = (await shell.boundingBox())!.x;
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();

  expect((await toggle.boundingBox())!.x - shellX).toBe(92);
  await page.evaluate(() => window.productTest.systemFullscreen(true));
  await expect(shell).toHaveClass(/native-fullscreen/);
  expect((await toggle.boundingBox())!.x - shellX).toBe(16);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect((await toggle.boundingBox())!.x - shellX).toBe(16);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect((await toggle.boundingBox())!.x - shellX).toBe(16);

  await page.evaluate(() => window.productTest.systemFullscreen(false));
  await expect(shell).not.toHaveClass(/native-fullscreen/);
  expect((await toggle.boundingBox())!.x - shellX).toBe(92);
});

test('macOS history reveals the selected file without reordering Recently opened', async ({ page }) => {
  await openFixture(page);
  for (const id of ['md', 'other', 'plain']) {
    await page.evaluate(value => window.productTest.open([value]), id);
    await active(page, id);
  }
  const order = () => page.evaluate(() => window.productTest.snapshot().order.readingIds);
  const row = (id: string) => page.locator(`[data-document-id="${id}"] .doc-activate`);
  // Leave room for the heading and two rows so the oldest file needs a reveal.
  await page.locator('.document-list').evaluate(list => { list.style.maxHeight = '96px'; });
  await expect(row('md')).not.toBeInViewport();
  const checkVisit = async (id: string) => {
    await active(page, id);
    expect(await order()).toEqual(['plain', 'other', 'md']);
    await expect(row(id)).toHaveAttribute('aria-current', 'page');
    await expect(row(id)).toBeInViewport({ ratio: 1 });
  };
  await page.locator('.file-back').click(); await checkVisit('other');
  await page.keyboard.press('Alt+ArrowLeft'); await checkVisit('md');
  await page.locator('.file-forward').click(); await checkVisit('other');
  await page.keyboard.press('Alt+ArrowRight'); await checkVisit('plain');

  await row('other').click(); await checkVisit('other');
  await page.locator('.file-back').click(); await checkVisit('plain');
  await page.locator('.file-forward').click(); await checkVisit('other');
});

test('macOS back and forward follow actual visits, prune closed files and branch on open', async ({ page }) => {
  await openFixture(page);
  const back = page.locator('.file-back'), forward = page.locator('.file-forward');
  for (const id of ['md', 'other', 'plain']) {
    await page.evaluate(value => window.productTest.open([value]), id);
    await active(page, id);
  }
  await back.click(); await active(page, 'other');
  await forward.click(); await active(page, 'plain');
  await page.keyboard.press('Alt+ArrowLeft'); await active(page, 'other');
  await page.keyboard.press('Alt+ArrowRight'); await active(page, 'plain');
  await back.click(); await active(page, 'other');
  await page.evaluate(() => window.productTest.open(['code'])); await active(page, 'code');
  await expect(forward).toBeDisabled();
  await page.locator('[data-document-id="md"] .doc-activate').click(); await active(page, 'md');
  await page.locator('[data-document-id="md"] .doc-activate').click();
  await back.click(); await active(page, 'code');
  await page.evaluate(() => window.productTest.app().close('other'));
  await back.click(); await active(page, 'md');
  await expect(back).toBeDisabled();
  await forward.click(); await active(page, 'code');
});
