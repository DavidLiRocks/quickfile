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

async function settlePanels(page: Page) {
  await page.locator('.app-shell').evaluate(async shell => {
    const animations = shell.getAnimations({ subtree: true }).filter(animation =>
      animation instanceof CSSTransition && ['transform', 'grid-template-columns', 'margin-inline-end', 'padding-left'].includes(animation.transitionProperty));
    await Promise.allSettled(animations.map(animation => animation.finished));
  });
}

test('both side panels slide with the reader, and reduced motion skips the transition', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openFixture(page);
  await page.evaluate(() => window.productTest.open(['md']));
  await active(page, 'md');
  await expect(page.locator('.outline-panel')).toBeVisible();
  await settlePanels(page);
  const move = (side: 'sidebar' | 'outline') => page.evaluate(side => {
    const panel = document.querySelector(side === 'sidebar' ? '.sidebar' : '.outline-panel')!;
    const toggle = document.querySelector<HTMLButtonElement>(side === 'sidebar' ? '.sidebar-toggle' : '.toolbar-end .outline-toggle')!;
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
  }, side);
  for (const side of ['sidebar', 'outline'] as const) {
    for (let i = 0; i < 2; i++) {
      const { start, middle, end } = await move(side);
      for (const key of ['x', 'width'] as const) {
        expect(middle[key]).toBeGreaterThan(Math.min(start[key], end[key]));
        expect(middle[key]).toBeLessThan(Math.max(start[key], end[key]));
      }
    }
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const side of ['sidebar', 'outline'] as const) {
    const { start, middle, end } = await move(side);
    expect(end).not.toEqual(start);
    expect(middle).toEqual(end);
  }
});

for (const layout of ['macos-titlebar&share', 'share']) {
  test(`${layout} outline and resize handle start below the full editor toolbar`, async ({ page }) => {
    await openFixture(page, layout);
    await page.evaluate(() => window.productTest.open(['md']));
    await active(page, 'md');
    await expect(page.locator('.outline-panel')).toBeVisible();
    await settlePanels(page);
    const toolbar = page.locator('.rw-toolbar');
    await expect(toolbar).toHaveCSS('border-bottom-width', '0px');
    for (const width of [1180, 800]) {
      await page.setViewportSize({ width, height: 800 });
      const bar = (await toolbar.boundingBox())!;
      const body = (await page.locator('.rw-body').boundingBox())!;
      const outline = (await page.locator('.outline-panel').boundingBox())!;
      const handle = (await page.locator('.outline-separator').boundingBox())!;
      expect(outline.y).toBe(bar.y + bar.height);
      expect(handle.y).toBe(outline.y);
      expect(body.y).toBeLessThan(bar.y);
      expect(body.x + body.width).toBe(outline.x);
      expect(bar.x + bar.width).toBe(outline.x + outline.width);
    }
  });
}

test('macOS outline shares the document surface below the full title bar in both themes', async ({ page }) => {
  await openFixture(page);
  await page.evaluate(() => window.productTest.open(['md']));
  await active(page, 'md');
  const toggle = page.locator('.toolbar-end .outline-toggle');
  const panel = page.locator('.outline-panel');
  const toolbar = page.locator('.rw-toolbar');
  const marker = page.locator('.outline-item.current-heading');
  await expect(marker).toBeVisible();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const open = await toggle.boundingBox();
    const color = await toggle.evaluate(node => getComputedStyle(node).color);
    await expect(panel).toHaveCSS('background-color', await page.locator('.workspace').evaluate(node => getComputedStyle(node).backgroundColor));
    await expect(panel).toHaveCSS('border-inline-start-width', '1px');
    await expect(panel.locator('header')).toHaveCSS('border-bottom-width', '0px');
    const bar = (await toolbar.boundingBox())!;
    expect((await panel.boundingBox())!.y).toBe(bar.y + bar.height);
    expect(await marker.evaluate(node => getComputedStyle(node, '::before').width)).toBe('2px');
    await toggle.click();
    await expect(panel).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(await toggle.boundingBox()).toEqual(open);
    expect(await toggle.evaluate(node => getComputedStyle(node).color)).not.toBe(color);
    await toggle.click();
    await expect(panel).toBeVisible();
  }
});

async function expectDocumentStart(page: Page, pane: 'preview' | 'source') {
  const scroller = page.locator(pane === 'preview' ? '.qf-md-preview' : '.rw-source .cm-scroller');
  const position = await scroller.evaluate(async node => {
    // Let the editor measure the new pane and split scrolling synchronize.
    for (let i = 0; i < 5; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    const toolbar = document.querySelector('.rw-toolbar')!.getBoundingClientRect();
    const first = node.querySelector('.qf-md-preview-content > :first-child, .cm-line')!;
    return { scroll: node.scrollTop, gap: first.getBoundingClientRect().top - toolbar.bottom };
  });
  expect(position.scroll).toBe(0);
  expect(position.gap).toBeGreaterThanOrEqual(12 + 16); // fade extension + narrowest reading inset
}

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
  expect(alpha[20]).toBeCloseTo(.9, 2);
  expect(alpha[bar.y]).toBeCloseTo(.9, 2);
  expect(alpha[bar.y + 20]).toBeLessThan(.9);
  expect(alpha[bar.y + 20]).toBeGreaterThan(.7);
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

for (const layout of ['macos-titlebar', 'standard']) {
  test(`${layout} suppresses WebView menus on bars and blank areas but keeps the file menu`, async ({ page }) => {
    await openFixture(page, layout);
    await expect(page.locator('.empty-state')).toBeVisible();
    expect(await page.locator('.empty-state').evaluate(contextMenuPrevented)).toBe(true);
    await page.evaluate(() => window.productTest.open(['md']));
    await active(page, 'md');
    await page.locator('.sidebar-toggle').click();
    await expect(page.locator('.outline-panel')).toBeVisible();
    await settlePanels(page);
    for (const selector of [
      '#app', '.toolbar', '.document-title .filename-text', '.toolbar-end .outline-toggle', '.rw-toolbar', '.rw-modes button:first-child',
      '.sidebar-separator', '.outline-separator', '.outline-tree',
    ]) {
      expect(await page.locator(selector).evaluate(contextMenuPrevented), selector).toBe(true);
    }
    expect(await page.getByRole('searchbox').evaluate(contextMenuPrevented)).toBe(false);

    const clicks = await page.evaluateHandle(() => {
      const results: boolean[] = [];
      window.addEventListener('contextmenu', event => results.push(event.defaultPrevented));
      return results;
    });
    for (const selector of ['.document-list', '.qf-md-preview', '.outline-panel']) {
      const { x, y, width, height } = (await page.locator(selector).boundingBox())!;
      const offsets = selector === '.qf-md-preview' ? [20, width - 20] : [width / 2];
      for (const offset of offsets) await page.mouse.click(x + offset, y + height / 2, { button: 'right' });
    }
    expect(await clicks.jsonValue()).toEqual([true, true, true, true]);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.locator('.doc-activate').click({ button: 'right' });
    await expect(page.getByRole('menu')).toBeVisible();
  });

  test(`${layout} Markdown keeps the first line below the fade when revealing source`, async ({ page }) => {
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
      await toolbar.getByRole('button', { name: 'Split View' }).click();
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
          await toolbar.getByRole('button', { name: 'Split View' }).click();
          expect((await page.locator('.rw-source').boundingBox())!.y).toBe(body.y);
          expect((await preview.boundingBox())!.y).toBe(body.y);
        }
      } else {
        expect(background).toContain('linear-gradient');
        expect(body.y).toBeLessThan(bar.y);
      }
    }
  });

  test(`${layout} groups file and reader actions in the title bar for the active document`, async ({ page }) => {
    await openFixture(page, `${layout}&share=enabled&locale=en`);
    const actions = page.locator('.toolbar .toolbar-end');
    const content = page.locator('.rw-toolbar');
    await expect(actions.locator('.outline-toggle, .fullscreen-toggle').filter({ visible: true })).toHaveCount(0);
    for (const id of ['md', 'pdf', 'other']) {
      await page.evaluate(id => window.productTest.open([id]), id);
      await active(page, id);
      for (const name of ['Share with', 'Show enclosing folder in Finder', 'Document outline', 'Fullscreen preview']) {
        await expect(actions.getByRole('button', { name, exact: true })).toBeVisible();
      }
      await expect(actions.getByRole('button', { name: 'Version history' })).toBeVisible({ visible: id !== 'other' });
      await expect(content.locator('.rw-toolbar-end, .outline-toggle, .fullscreen-toggle')).toHaveCount(0);
      await expect(actions.or(content).getByRole('button', { name: /^(Reload|Save)/, includeHidden: true })).toHaveCount(0);
    }
    await page.evaluate(() => window.productTest.update('other', '# Reloaded content'));
    await page.evaluate(() => window.productTest.command('reload'));
    await expect(page.locator('.qf-md-preview-content')).toContainText('Reloaded content');
  });
}

test('code tools keep Format Source ahead of indentation and group the overflow menu', async ({ page }) => {
  await openFixture(page, 'macos-titlebar&locale=en');
  await page.evaluate(() => window.productTest.open(['code']));
  await active(page, 'code');
  const tools = page.locator('.rw-secondary');
  const labels = ['Undo', 'Redo', 'Find', 'Replace', 'Format Source', 'Increase Indent', 'Decrease Indent', 'Wrap Lines'];
  await expect.poll(() => tools.locator('button').evaluateAll(items => items.map(item => item.getAttribute('aria-label')))).toEqual(labels);
  // Leave room for exactly the history and search pairs.
  await tools.evaluate(node => { node.style.flex = '0 0 120px'; });
  await page.setViewportSize({ width: 800, height: 560 });
  await page.getByRole('button', { name: 'More Tools', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'More Tools' });
  await expect(menu.getByRole('menuitem').first()).toHaveAccessibleName('Format Source');
  await expect(menu.locator('.rw-group-start')).toHaveAccessibleName('Wrap Lines');
  await menu.getByRole('menuitem', { name: 'Format Source' }).click();
  await expect(page.locator('.cm-content')).toContainText('"value": 1');
});

test('Markdown keeps only mode controls across modes and window sizes, and shortcuts still edit', async ({ page }) => {
  await openFixture(page, 'macos-titlebar&share=enabled&locale=en');
  await page.evaluate(() => window.productTest.open(['md']));
  await active(page, 'md');
  const more = page.locator('.toolbar-end').getByRole('button', { name: 'More Tools' });
  const toolbar = page.locator('.rw-toolbar');
  for (const width of [1180, 800]) {
    await page.setViewportSize({ width, height: 560 });
    for (const name of ['Preview', 'Split View', 'Source']) {
      const mode = toolbar.getByRole('button', { name, exact: true });
      await mode.click();
      await expect(mode).toHaveAttribute('aria-pressed', 'true');
      await expect(toolbar.getByRole('button')).toHaveCount(3);
      await expect(page.locator('.rw-more-menu button')).toHaveCount(0);
      await expect(more).toBeHidden();
    }
  }
  const editor = page.locator('.rw-source .cm-content');
  await editor.focus();
  const modifier = await page.evaluate(() => navigator.platform.startsWith('Mac') ? 'Meta' : 'Control');
  await page.keyboard.press(`${modifier}+Shift+Digit9`);
  await expect(editor).toContainText('- [ ]');
  await expect(page.locator('.save-status')).toBeVisible();
  await expect(page.locator('.toolbar-end .fullscreen-toggle')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press(`${modifier}+Shift+Digit9`);
  await expect(editor).not.toContainText('- [ ]');
});

test('macOS toolbar stays aligned across sidebar changes, narrow windows and fullscreen', async ({ page }) => {
  await openFixture(page);
  const bar = page.locator('.app-shell > .toolbar');
  await expect(bar).toHaveAttribute('data-tauri-drag-region', '');
  await expect(page.locator('.brand,.sidebar-toggle-slot')).toHaveCount(0);
  await expect(bar.locator('.filename-text')).toHaveText('QuickFile');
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
    const endInset = node.getBoundingClientRect().right - box('.toolbar-end .fullscreen-toggle').right;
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
  await bar.locator('.filename-text .path-basename').click({ clickCount: 3 });
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('/Projects/' + 'folder/'.repeat(30) + 'architecture.md');
  const outline = bar.locator('.outline-toggle');
  await outline.click();
  await expect(page.locator('.outline-panel')).toBeHidden();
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
  const more = bar.locator('.rw-toolbar-end button[aria-haspopup=menu]');
  await expect(more).toBeHidden();
  await expect.poll(async () => (await geometry()).slotOffset).toBeLessThan(1);
  const widestSidebar = await geometry();
  expect(widestSidebar.backInset).toBe(widestSidebar.endInset);
  expect(widestSidebar.space).toBeGreaterThan(0);
  await expect.poll(() => page.locator('.rw-secondary').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await page.evaluate(() => window.productTest.app().editing!.diagnostics.add({
    documentId: 'md', category: 'system', code: 'TEST', severity: 'warning', message: 'Title bar diagnostic',
  }));
  const diagnostics = bar.locator('.toolbar-end button[data-count]');
  await diagnostics.click();
  await expect(page.locator('.rw-diagnostics')).toContainText('Title bar diagnostic');
  await page.keyboard.press('Escape');
  await expect(diagnostics).toBeFocused();
  await expect(more).toBeHidden();
  for (const button of await bar.locator('.toolbar-end button:visible').all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
    const rect = (await button.boundingBox())!;
    expect(rect.y + rect.height / 2).toBe(22);
  }
  await outline.click();
  await expect(page.locator('.app-shell')).toHaveClass(/outline-overlay/);
  await expect(page.locator('.outline-panel')).toHaveCSS('top', '84px');
  await expect(page.locator('.outline-separator')).toHaveCSS('top', '84px');
  await page.keyboard.press('Escape');
  await expect(page.locator('.outline-panel')).toBeHidden();
  await bar.locator('.share-trigger').click();
  await expect(page.locator('.share-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await bar.locator('.fullscreen-toggle').click();
  await expect(bar).toBeHidden();
  await expect(workspace).toHaveCSS('border-bottom-left-radius', '0px');
  expect((await workspace.boundingBox())!.width).toBe(800);
  await page.locator('.reader-fullscreen-exit').click();
  await expect(bar).toBeVisible();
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
