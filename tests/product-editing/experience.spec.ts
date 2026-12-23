import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type {} from './fixture';
const split = (page: Page) => page.getByRole('button', { name: '双栏', exact: true });
const preview = (page: Page) => page.getByRole('button', { name: '预览', exact: true });
// The catalog isolates interpolated filenames and shortcuts for bidirectional text.
const linkBack = (page: Page, file: string) => page.getByRole('button', {
  name: `返回来源：\u2068${file}\u2069（\u2068Alt+←\u2069）`, exact: true,
});
const ratio = (page: Page) => page.evaluate(() => (window.productTest.app().editing!.workspace.captureView() as { splitRatio: number }).splitRatio);
async function open(page: Page, id: string) {
  await page.evaluate(id => window.productTest.open([id]), id);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending), { timeout: 30000 }).toBeNull();
  await expect.poll(() => page.evaluate(id => window.productTest.app().isInteractive(id, window.productTest.snapshot().generation), id)).toBe(true);
}
test.beforeEach(async ({ page }) => { await page.goto('/tests/product-editing/fixture.html'); await page.waitForFunction(() => !!window.productTest); });

async function trackViewMenu(page: Page) {
  await page.evaluate(() => {
    Object.assign(window, { __TAURI_INTERNALS__: {
      async invoke(command: string, payload: { state: Record<string, boolean | null> }) {
        if (command !== 'sync_view_menu') return;
        const menu = JSON.parse(document.body.dataset.viewMenu ?? '{}');
        document.body.dataset.viewMenu = JSON.stringify({ ...menu, ...payload.state });
      },
    } });
  });
  return () => page.evaluate(() => JSON.parse(document.body.dataset.viewMenu ?? '{}'));
}

test('View menu follows toolbar changes, panel visibility and per-document Markdown preferences', async ({ page }) => {
  const menu = await trackViewMenu(page);
  await open(page, 'md');
  expect(await menu()).toMatchObject({ 'view-preview': true, 'view-source': false, 'view-split': false, 'view-sync': true });
  await page.evaluate(() => window.productTest.command('view-sync'));
  await expect.poll(menu).toMatchObject({ 'view-sync': false });
  await split(page).click();
  expect(await menu()).toMatchObject({ 'view-preview': false, 'view-split': true });
  await page.evaluate(() => window.productTest.command('view-source'));
  await expect(page.getByRole('button', { name: '源文', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.productTest.command('view-wrap'));
  await expect(page.locator('.rw-source .cm-content')).toHaveClass(/cm-lineWrapping/);
  const sidebar = page.locator('.sidebar-toggle');
  const expanded = await sidebar.getAttribute('aria-expanded') === 'true';
  await page.evaluate(() => window.productTest.command('view-sidebar'));
  await expect(sidebar).toHaveAttribute('aria-expanded', String(!expanded));
  expect(await menu()).toMatchObject({ 'view-sidebar': !expanded, 'view-wrap': true, 'view-sync': false });
  await open(page, 'other');
  expect(await menu()).toMatchObject({ 'view-sync': true });
  await page.evaluate(() => window.productTest.app().activate('md'));
  await expect.poll(menu).toMatchObject({ 'view-source': true, 'view-sync': false });
  await open(page, 'html');
  expect(await menu()).toMatchObject({ 'view-preview': true, 'view-sync': null, 'view-wrap': null });
  await open(page, 'pdf');
  expect(await menu()).toMatchObject({ 'view-preview': null, 'view-source': null, 'view-split': null, 'view-sync': null, 'view-focus-mode': false });
});

test('View menu zoom follows document, bounds, and fixed versus fitted PDF size', async ({ page }) => {
  const menu = await trackViewMenu(page);
  const run = (command: 'zoom-in' | 'zoom-out' | 'zoom-reset') => page.evaluate(command => window.productTest.command(command), command);
  await open(page, 'md');
  const zoom = page.locator('.rw-zoom');
  expect(await menu()).toMatchObject({ 'zoom-in': false, 'zoom-out': false, 'zoom-reset': null });
  await run('zoom-in');
  await expect(zoom).toHaveText('110%');
  expect(await menu()).toMatchObject({ 'zoom-reset': false });
  await zoom.hover();
  await expect(zoom).toHaveAttribute('title', '恢复至 100%');
  await zoom.click();
  await expect(zoom).toBeHidden();
  await expect.poll(menu).toMatchObject({ 'zoom-reset': null });
  for (let i = 0; i < 5; i++) await run('zoom-in');
  await expect(zoom).toHaveText('200%');
  expect(await menu()).toMatchObject({ 'zoom-in': null, 'zoom-out': false });
  await run('zoom-reset');
  await expect(zoom).toBeHidden();
  for (let i = 0; i < 3; i++) await run('zoom-out');
  await expect(zoom).toHaveText('50%');
  expect(await menu()).toMatchObject({ 'zoom-in': false, 'zoom-out': null });
  await open(page, 'plain');
  expect(await menu()).toMatchObject({ 'zoom-out': false, 'zoom-reset': null });
  await open(page, 'pdf');
  await page.evaluate(() => window.productTest.app().editing!.workspace.setPreviewStatus({
    documentId: 'pdf', zoomPercent: 100, zoomMode: 'fit-width',
  }));
  expect(await menu()).toMatchObject({ 'zoom-reset': false });
  await run('zoom-reset');
  await expect.poll(menu).toMatchObject({ 'zoom-reset': null });
});

test('View menu toggles Focus Mode without taking over an existing fullscreen window', async ({ page }) => {
  const menu = await trackViewMenu(page);
  const toggle = () => page.evaluate(() => window.productTest.command('view-focus-mode'));
  const fullscreen = () => page.evaluate(() => window.productTest.fullscreen().actual);
  await open(page, 'md');
  await split(page).click();
  await page.evaluate(() => window.productTest.systemFullscreen(true));
  await expect.poll(menu).toMatchObject({ 'view-focus-mode': false });
  await toggle();
  await expect(page.locator('.reader-fullscreen-exit')).toBeVisible();
  await expect.poll(menu).toMatchObject({ 'view-focus-mode': true, 'view-sidebar': null });
  await toggle();
  await expect(split(page)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(menu).toMatchObject({ 'view-focus-mode': false });
  expect(await fullscreen()).toBe(true);

  await page.evaluate(() => window.productTest.systemFullscreen(false));
  await page.locator('.fullscreen-toggle').click();
  await expect.poll(fullscreen).toBe(true);
  await expect.poll(menu).toMatchObject({ 'view-focus-mode': true });
  await page.keyboard.press('Escape');
  await expect.poll(menu).toMatchObject({ 'view-focus-mode': false });
  expect(await fullscreen()).toBe(false);

  await page.evaluate(() => window.productTest.app().close('md'));
  await expect.poll(menu).toMatchObject({ 'view-focus-mode': null });
  await toggle();
  await expect(page.locator('.reader-fullscreen-exit')).toBeHidden();
  expect(await fullscreen()).toBe(false);

  await open(page, 'pdf');
  await toggle();
  await expect.poll(fullscreen).toBe(true);
  await expect.poll(menu).toMatchObject({ 'view-focus-mode': true });
  await page.locator('.reader-fullscreen-exit').click();
  await expect.poll(menu).toMatchObject({ 'view-focus-mode': false });
  expect(await fullscreen()).toBe(false);
});

test('Edit menu follows preview, source permissions, PDF and empty workspace', async ({ page }) => {
  await page.evaluate(() => {
    Object.assign(window, { __TAURI_INTERNALS__: {
      async invoke(command: string, state: { find: boolean; replace: boolean }) {
        if (command === 'sync_search_menu') document.body.dataset.searchMenu = JSON.stringify(state);
      },
    } });
  });
  const menu = (find: boolean, replace: boolean) =>
    expect(page.locator('body')).toHaveAttribute('data-search-menu', JSON.stringify({ find, replace }));
  const source = page.locator('.rw-search input[type=search]');
  const replacement = page.locator('.rw-search input[type=text]');
  await open(page, 'md');
  await menu(true, true);
  await page.evaluate(() => window.productTest.command('find'));
  await expect(page.locator('.qf-preview-find input[type=search]')).toBeFocused();
  await page.evaluate(() => window.productTest.command('replace'));
  await expect(page.locator('.qf-preview-find')).toBeHidden();
  await expect(source).toBeFocused();
  await expect(replacement).toBeVisible();
  await source.press('Escape');
  await page.evaluate(() => window.productTest.app().editing!.session.buffers.setWritable('md', false));
  await menu(true, false);
  await page.evaluate(() => window.productTest.command('replace'));
  await expect(source).toBeHidden();
  await page.evaluate(() => window.productTest.command('find'));
  await expect(source).toBeFocused();
  await expect(replacement).toBeHidden();
  await page.evaluate(() => window.productTest.app().close('md'));
  await menu(false, false);
  await open(page, 'pdf');
  await menu(true, false);
  await page.evaluate(() => window.productTest.command('find'));
  await expect(page.locator('.qf-preview-find input[type=search]')).toBeFocused();
});

test('macOS fullscreen shortcut enters content fullscreen and restores the editor', async ({ page }) => {
  await page.evaluate(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
  await open(page, 'md');
  await page.evaluate(() => window.productTest.command('view-source'));
  if (await page.locator('.sidebar-toggle').getAttribute('aria-expanded') === 'false') await page.locator('.sidebar-toggle').click();
  const editor = page.locator('.cm-content');
  await editor.focus();
  const shell = page.locator('.app-shell');
  const fullscreen = () => page.evaluate(() => window.productTest.fullscreen().actual);

  await page.keyboard.press('Control+Meta+f');
  await expect.poll(fullscreen).toBe(true);
  await expect(shell).toHaveClass(/reader-fullscreen/);
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(page.locator('.rw-toolbar')).toBeHidden();
  await expect(page.locator('.rw-source')).toBeHidden();
  await expect(page.locator('.reader-fullscreen-exit')).toBeVisible();
  await expect(page.locator('.fullscreen-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.qf-md-preview')).toBeFocused();
  await page.keyboard.press('Meta+f');
  await expect(page.locator('.qf-preview-find input[type=search]')).toBeFocused();

  await page.keyboard.press('Control+Meta+f');
  await expect.poll(fullscreen).toBe(false);
  await expect(shell).not.toHaveClass(/reader-fullscreen/);
  await expect(page.locator('.sidebar')).toBeVisible();
  await expect(page.locator('.rw-source')).toBeVisible();
  await expect(page.locator('.reader-fullscreen-exit')).toBeHidden();
  await expect(page.locator('.fullscreen-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: '源文', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(editor).toBeFocused();
});

test('macOS fullscreen shortcut requires a document and preserves an existing fullscreen window', async ({ page }) => {
  await page.evaluate(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
  const toggle = () => page.keyboard.press('Control+Meta+f');
  const fullscreen = () => page.evaluate(() => window.productTest.fullscreen().actual);
  await toggle();
  expect(await fullscreen()).toBe(false);
  await open(page, 'md');
  await split(page).click();
  await page.evaluate(() => window.productTest.systemFullscreen(true));
  await toggle();
  await expect(page.locator('.reader-fullscreen-exit')).toBeVisible();
  await expect(page.locator('.rw-source')).toBeHidden();
  await toggle();
  await expect(split(page)).toHaveAttribute('aria-pressed', 'true');
  expect(await fullscreen()).toBe(true);
});

test('native fullscreen on startup focuses the restored document at its saved position', async ({ page }) => {
  await page.evaluate(() => sessionStorage.setItem('reading-entrypaths', JSON.stringify({
    previous: 'md', disk: { md: '# Restored\n\n' + 'Paragraph.\n\n'.repeat(300) },
  })));
  await page.goto('/tests/product-editing/fixture.html?fullscreen');
  const pane = page.locator('.qf-md-preview');
  await expect(pane).toBeFocused();
  const top = await pane.evaluate(node => node.scrollTop);
  expect(top).toBeGreaterThan(0);
  await page.keyboard.press('PageDown');
  await expect.poll(() => pane.evaluate(node => node.scrollTop)).toBeGreaterThan(top);
});

test('native fullscreen focuses the last active split pane once and respects search', async ({ page }) => {
  await open(page, 'md');
  await split(page).click();
  const enter = page.locator('.fullscreen-toggle');
  const editor = page.locator('.rw-source .cm-content');
  const fullscreen = (active: boolean) => page.evaluate(active => window.productTest.systemFullscreen(active), active);
  await enter.focus();
  await fullscreen(true);
  await expect(page.locator('.qf-md-preview')).toBeFocused();
  await enter.focus();
  await fullscreen(true);
  await expect(enter).toBeFocused();
  await fullscreen(false);
  await editor.focus();
  await enter.focus();
  await fullscreen(true);
  await expect(editor).toBeFocused();
  await fullscreen(false);
  await page.evaluate(() => window.productTest.command('find'));
  const search = page.locator('.rw-search input[type=search]');
  await expect(search).toBeFocused();
  await fullscreen(true);
  await expect(search).toBeFocused();
});

for (const leave of [false, true]) test(`native fullscreen waits for a pending document (exit before ready: ${leave})`, async ({ page }) => {
  await page.evaluate(() => { window.productTest.holdRead('md'); void window.productTest.open(['md']); });
  await expect(page.locator('.rw-empty')).toContainText('正在读取源文');
  await page.evaluate(leave => {
    window.productTest.systemFullscreen(true);
    if (leave) window.productTest.systemFullscreen(false);
    window.productTest.holdRead(null);
  }, leave);
  const pane = page.locator('.qf-md-preview');
  await expect(pane).toBeVisible();
  if (leave) await expect(pane).not.toBeFocused();
  else await expect(pane).toBeFocused();
});

for (const alreadyFullscreen of [false, true]) test(`Focus Mode searches the preview and restores replacement on exit (fullscreen: ${alreadyFullscreen})`, async ({ page }) => {
  await open(page, 'md');
  await split(page).click();
  if (alreadyFullscreen) await page.evaluate(() => window.productTest.systemFullscreen(true));
  await page.getByRole('button', { name: '进入沉浸阅读模式', exact: true }).click();
  const exit = page.getByRole('button', { name: '退出沉浸阅读模式', exact: true });
  await expect(exit).toBeVisible();
  await page.evaluate(() => window.productTest.command('find'));
  await expect(page.locator('.qf-preview-find input[type=search]')).toBeFocused();
  await page.evaluate(() => window.productTest.command('replace'));
  await expect(page.locator('.rw-search')).toBeHidden();
  await exit.click();
  await expect(split(page)).toBeVisible();
  await expect(page.locator('.qf-preview-find input[type=search]')).toBeHidden();
  expect(await page.evaluate(() => window.productTest.fullscreen().actual)).toBe(alreadyFullscreen);
  await page.evaluate(() => window.productTest.command('replace'));
  await expect(page.locator('.rw-search input[type=text]')).toBeVisible();
});

for (const platform of ['MacIntel', 'Win32']) {
  test(`Edit shortcuts on ${platform} keep Hide free, preserve the query and support undo`, async ({ page }) => {
    await page.evaluate(platform => Object.defineProperty(navigator, 'platform', { value: platform }), platform);
    await open(page, 'plain');
    await page.locator('.cm-content').focus();
    const source = page.locator('.rw-search input[type=search]');
    const replacement = page.locator('.rw-search input[type=text]');
    expect(await page.evaluate(() => document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'h', code: 'KeyH', metaKey: true, bubbles: true, cancelable: true }),
    ))).toBe(true);
    await page.keyboard.press(platform === 'MacIntel' ? 'Meta+f' : 'Control+f');
    await expect(source).toBeFocused();
    await expect(replacement).toBeHidden();
    await source.fill('Plain');
    await page.keyboard.press(platform === 'MacIntel' ? 'Meta+Alt+f' : 'Control+h');
    await expect(replacement).toBeVisible();
    await expect(source).toBeFocused();
    await expect(source).toHaveValue('Plain');
    await replacement.fill('Changed');
    await page.getByRole('button', { name: '全部替换', exact: true }).click();
    await expect(page.locator('.cm-content')).toContainText('Changed text');
    await page.keyboard.press('Escape');
    await page.locator('.cm-content').focus();
    await page.evaluate(() => window.productTest.command('undo'));
    await expect(page.locator('.cm-content')).toContainText('Plain text');
  });
}

test('Insert and Format: application commands update native checks and live preview without saving', async ({ page }) => {
  await open(page, 'md');
  const disk = await page.evaluate(() => window.productTest.disk('md'));
  await page.evaluate(() => {
    Object.assign(window, { __TAURI_INTERNALS__: {
      async invoke(command: string, state: { checked: string[]; enabled: string[] }) {
        if (command === 'sync_editor_menu') {
          document.body.dataset.menuChecks = state.checked.join(',');
          document.body.dataset.menuEnabled = state.enabled.join(',');
        }
      },
    } });
  });
  await split(page).click();
  await page.evaluate(() => {
    const { view } = window.productTest.app().editing!.workspace.editor;
    view.focus(); view.dispatch({ selection: { anchor: 2, head: 7 } });
  });
  const body = page.locator('body');
  await expect(body).toHaveAttribute('data-menu-checks', 'heading-1');
  await page.evaluate(() => {
    window.productTest.command('heading-2');
    window.productTest.command('highlight');
  });
  await expect(body).toHaveAttribute('data-menu-checks', 'heading-2,highlight');
  await expect(page.locator('.qf-md-preview h2 mark')).toHaveText('Alpha');
  await page.evaluate(() => window.productTest.command('body'));
  await expect(body).toHaveAttribute('data-menu-checks', 'body,highlight');
  await expect(page.locator('.qf-md-preview p mark')).toHaveText('Alpha');
  await page.evaluate(() => window.productTest.command('undo'));
  await expect(body).toHaveAttribute('data-menu-checks', 'heading-2,highlight');
  await page.evaluate(() => window.productTest.command('code-block'));
  await expect(page.locator('.qf-md-preview pre code')).toContainText('Alpha');
  await preview(page).click();
  await expect(body).toHaveAttribute('data-menu-enabled', '');
  expect(await page.evaluate(() => window.productTest.disk('md'))).toEqual(disk);
});

function displayedDirectory(page: Page) {
  return page.locator('.document-title .filename-text .path-prefix').evaluate(prefix =>
    prefix.getAttribute('data-marker')! + prefix.lastChild!.textContent);
}

test('title keeps one folder unless matching filenames require a longer distinct suffix', async ({ page }) => {
  await open(page, 'md');
  await open(page, 'other');
  await page.evaluate(() => window.productTest.app().shell.setHomeDirectory('/Users/demo'));
  const show = (id: string, displayPath: string) => page.evaluate(async ({ id, displayPath }) => {
    const app = window.productTest.app(), entry = app.getSnapshot().documents.find(doc => doc.id === id)!;
    await app.acceptBatch({ successes: [{ inputIndex: 0, document: { ...entry, fileRef: entry.fileRef!, displayName: 'notes.md', displayPath } }], failures: [] });
  }, { id, displayPath });
  await show('md', '/Users/demo/notes.md');
  await expect.poll(() => displayedDirectory(page)).toBe('~/');
  await show('md', '/Users/demo/Desktop/notes.md');
  await expect.poll(() => displayedDirectory(page)).toBe('~/Desktop/');
  await expect(page.locator('.document-title .path-label')).toHaveAttribute('title', '/Users/demo/Desktop/notes.md');
  await show('md', '/Users/demo2/Desktop/notes.md');
  await expect.poll(() => displayedDirectory(page)).toBe('…/Desktop/');
  await show('md', '/Users/demo/projects/docs/notes.md');
  await expect.poll(() => displayedDirectory(page)).toBe('…/docs/');
  await show('md', '/Users/demo/projects/alpha/docs/v1/notes.md');
  await expect.poll(() => displayedDirectory(page)).toBe('…/v1/');
  await show('other', '/Users/demo/projects/beta/docs/v2/notes.md');
  await expect.poll(() => displayedDirectory(page)).toBe('…/v2/');
  await show('other', '/Users/demo/projects/beta/docs/v1/notes.md');
  await expect(page.locator('.document-title .path-label')).toHaveAttribute('title', '/Users/demo/projects/beta/docs/v1/notes.md');
  await expect.poll(() => displayedDirectory(page)).toBe('…/beta/docs/v1/');
  await page.evaluate(() => window.productTest.app().activate('md'));
  const label = page.locator('.document-title .path-label');
  await expect(label).toHaveAttribute('title', '/Users/demo/projects/alpha/docs/v1/notes.md');
  await expect.poll(() => displayedDirectory(page)).toBe('…/alpha/docs/v1/');
  const slot = page.locator('.document-title');
  await slot.evaluate(node => { node.style.maxWidth = '150px'; });
  await expect.poll(() => displayedDirectory(page)).toBe('…/v1/');
  await slot.evaluate(node => { node.style.maxWidth = ''; });
  await expect.poll(() => displayedDirectory(page)).toBe('…/alpha/docs/v1/');
  await page.evaluate(() => window.productTest.app().close('other'));
  await expect.poll(() => displayedDirectory(page)).toBe('…/v1/');
});

test('header folds whole directories and keeps the filename visible as the title shrinks and grows', async ({ page }) => {
  await open(page, 'md');
  const path = '/Users/示例/Projects/' + 'long parent directory/'.repeat(12) + 'architecture.md';
  await page.evaluate(async path => {
    const app = window.productTest.app(), entry = app.getSnapshot().documents.find(entry => entry.id === 'md')!;
    await app.acceptBatch({ successes: [{ inputIndex: 0, document: { ...entry, fileRef: entry.fileRef!, displayName: 'architecture.md', displayPath: path } }], failures: [] });
  }, path);
  await page.mouse.move(50, 750);
  const label = page.locator('.document-title .filename-label');
  await expect(label.locator('.filename-text')).toHaveText(path); await expect(label).toHaveAttribute('title', path);
  await expect(page.locator('.document-title h1')).toHaveAccessibleName(path);
  await expect(label.locator('.filename-text > .path-basename')).toHaveText('architecture.md');
  const parent = '…/long parent directory/';
  const slot = page.locator('.document-title');
  for (const [width, expected] of [[500, parent], [320, parent], [165, ''], [500, parent]] as const) {
    await slot.evaluate((node, width) => { node.style.maxWidth = `${width}px`; }, width);
    await expect.poll(() => displayedDirectory(page)).toBe(expected);
    // ResizeObserver can update the offset even when the path text is unchanged.
    await expect.poll(() => slot.evaluate(node => {
      const icon = node.querySelector('.header-type')!.getBoundingClientRect();
      const name = node.querySelector('.filename-text .path-basename')!.getBoundingClientRect();
      const bounds = node.getBoundingClientRect();
      return Math.abs(icon.left + name.right - bounds.left - bounds.right) / 2;
    })).toBeLessThan(1);
    const style = await label.evaluate(node => {
      const prefix = node.querySelector<HTMLElement>('.path-prefix')!, name = node.querySelector<HTMLElement>('.path-basename')!;
      const bounds = node.getBoundingClientRect(), rect = name.getBoundingClientRect();
      return { muted: getComputedStyle(prefix).color, emphasized: getComputedStyle(name).color,
        nameFits: name.scrollWidth <= name.clientWidth, visible: rect.left >= bounds.left && rect.right <= bounds.right + 1 };
    });
    expect(style.muted).not.toBe(style.emphasized); expect(style.nameFits).toBe(true); expect(style.visible).toBe(true);
  }
  await label.hover(); await page.waitForTimeout(400);
  expect(await label.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
  await page.mouse.move(50, 750); await expect(label.locator('.filename-text > .path-basename')).toHaveText('architecture.md');
  expect(await label.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
});

for (const clipped of [false, true]) test(`triple-click never selects the ${clipped ? 'clipped' : 'visible'} title path`, async ({ page }) => {
  await open(page, 'md');
  const path = '/Users/测试 用户/Project  name/' + (clipped ? 'long parent  directory/'.repeat(12) : '') + 'report  final (draft).md';
  await page.evaluate(async path => {
    const app = window.productTest.app(), entry = app.getSnapshot().documents.find(entry => entry.id === 'md')!;
    app.shell.setHomeDirectory('/Users/测试 用户');
    await app.acceptBatch({ successes: [{ inputIndex: 0, document: { ...entry, fileRef: entry.fileRef!, displayName: 'report  final (draft).md', displayPath: path } }], failures: [] });
  }, path);
  await page.mouse.move(50, 750);
  const label = page.locator('.document-title .filename-label');
  const line = await label.locator('.filename-text').evaluate(node => {
    const prefix = node.querySelector('.path-prefix')!.getBoundingClientRect(), name = node.querySelector('.path-basename')!.getBoundingClientRect();
    return { prefixTop: prefix.top, nameTop: name.top, prefixBottom: prefix.bottom, nameBottom: name.bottom };
  });
  expect(line.prefixTop).toBe(line.nameTop); expect(line.prefixBottom).toBe(line.nameBottom);
  if (clipped) await page.locator('.document-title').evaluate(node => { node.style.maxWidth = '200px'; });
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await label.click({ clickCount: 3, position: { x: 8, y: 5 } });
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
  await expect(label).toHaveCSS('cursor', 'default');
  expect(await label.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
});

test('Finder action uses the current registration without saving or replacing the editor and reports failures', async ({ page }) => {
  await expect(page.locator('.toolbar-end').getByRole('button', { name: /Finder/ })).toHaveCount(0);
  const reveal = async () => {
    await page.locator('.path-label').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在 Finder 中显示' }).click();
  };
  await open(page, 'md'); await split(page).click();
  await page.locator('.rw-source .cm-content').click(); await page.keyboard.insertText('Draft ');
  await page.evaluate(() => { (window as unknown as { retainedEditor: unknown }).retainedEditor = window.productTest.app().editing!.workspace.editor.view; });
  const before = await page.evaluate(() => window.productTest.counts());
  await reveal();
  expect(await page.evaluate(() => window.productTest.counts().revealed)).toEqual([{ documentId: 'md', registrationId: 'reg-md-0' }]);
  await page.evaluate(() => window.productTest.repeat('md')); await reveal();
  const current = await page.evaluate(() => ({ counts: window.productTest.counts(), owner: window.productTest.snapshot().documents.find(entry => entry.id === 'md')!.registrationId,
    sameEditor: (window as unknown as { retainedEditor: unknown }).retainedEditor === window.productTest.app().editing!.workspace.editor.view, buffer: window.productTest.buffer('md') }));
  expect(current.counts.revealed.at(-1)).toEqual({ documentId: 'md', registrationId: current.owner });
  expect(current.counts.textReads).toBe(before.textReads); expect(current.counts.commits).toBe(before.commits);
  expect(current.sameEditor).toBe(true); expect(current.buffer.dirty).toBe(true); expect(current.buffer.text).toContain('Draft ');
  await page.evaluate(() => window.productTest.failReveal(true)); await reveal();
  await expect(page.locator('.rw-feedback')).toHaveText('无法在 Finder 中打开目录，请重试。');
});

test('sidebar toggle keeps its original position on the divider when expanded or collapsed', async ({ page }) => {
  await open(page, 'md');
  for (const width of [1180, 800]) {
    await page.setViewportSize({ width, height: 800 });
    for (const expanded of [false, true]) {
      const toggle = page.getByRole('button', { name: expanded ? '收起侧栏' : '展开侧栏', exact: true });
      await expect(toggle).toBeVisible();
      const geometry = await toggle.evaluate(async node => {
        const shell = document.querySelector('.app-shell')!;
        await Promise.allSettled(shell.getAnimations().map(animation => animation.finished));
        const rect = node.getBoundingClientRect(), toolbar = document.querySelector('.toolbar')!.getBoundingClientRect();
        const bounds = shell.getBoundingClientRect();
        return { left: rect.left, center: rect.left + rect.width / 2, top: rect.top, expectedTop: bounds.top + bounds.height * .48,
          expectedLeft: shell.classList.contains('sidebar-hidden') ? bounds.left : toolbar.left - rect.width / 2 };
      });
      expect(geometry.left).toBe(geometry.expectedLeft);
      if (expanded) expect(geometry.center).toBe(await page.locator('.sidebar').evaluate(node => node.getBoundingClientRect().right));
      expect(geometry.top).toBeCloseTo(geometry.expectedTop, 1);
      await toggle.focus(); await page.keyboard.press('Enter');
      expect(await page.evaluate(() => window.productTest.snapshot().layout.sidebarVisible)).toBe(!expanded);
    }
  }
});

test('hovering the Markdown split divider only changes the cursor', async ({ page }) => {
  await open(page, 'md');
  await split(page).click();
  const divider = page.locator('.rw-separator');
  const color = await divider.evaluate(node => getComputedStyle(node).backgroundColor);
  await divider.hover();
  await expect(divider).toHaveCSS('cursor', 'col-resize');
  await expect(divider).toHaveCSS('background-color', color);
});

test('Markdown and HTML open in preview and process-global split preferences ignore legacy storage on reload', async ({ page }) => {
  for (const id of ['md', 'html']) {
    await open(page, id); await expect(preview(page)).toHaveAttribute('aria-pressed', 'true'); await expect(page.locator('.rw-source')).toBeHidden();
  }
  await split(page).click();
  const available = await page.locator('.rw-body').evaluate(node => node.clientWidth - 1);
  expect((await ratio(page)) * available).toBeCloseTo(260);
  const separator = page.getByRole('separator', { name: '调整源文与预览宽度' });
  await separator.focus(); await page.keyboard.press('ArrowRight'); const remembered = await ratio(page); expect(remembered).toBeCloseTo(260 / available + .02);
  await open(page, 'md'); await split(page).click(); expect(await ratio(page)).toBe(remembered);
  await preview(page).click(); await split(page).click(); expect(await ratio(page)).toBe(remembered);
  // Native persistence is injected by M4. Old localStorage cannot seed the new policy.
  await page.evaluate(value => localStorage.setItem('quickfile.reading.split-ratio', String(value)), remembered);
  await page.reload(); await page.waitForFunction(() => !!window.productTest); await open(page, 'md');
  await split(page).click(); expect((await page.locator('.rw-source').boundingBox())!.width).toBe(260);
});

test('text and code open as one editor with source tools only, including after reload', async ({ page }) => {
  const content = page.locator('.rw-source .cm-content');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  for (const id of ['plain', 'code']) {
    await open(page, id);
    await expect(page.locator('.rw-modes')).toBeHidden();
    await expect(page.locator('.rw-preview')).toBeHidden();
    await expect(page.locator('.rw-separator')).toBeHidden();
    await expect(page.locator('.cm-editor')).toHaveCount(1);
    await expect(content).toBeEditable();
    await expect(button('同步滚动')).toHaveCount(0);
    await expect(button('格式化代码预览')).toHaveCount(0);
    await expect(button('格式化源文')).toHaveCount(id === 'code' ? 1 : 0);
    await expect(page.locator('button[data-label="定位源文行"]')).toHaveCount(0);
    await expect(button('替换')).toHaveCount(0);
    await button('自动换行').click();
    await expect(content).toHaveClass(/cm-lineWrapping/);
    await button('查找').click();
    await page.locator('.rw-search button[aria-expanded=false]').click();
    await expect(page.locator('.rw-search input[type=text]')).toBeVisible();
    await page.locator('.rw-search input[type=search]').fill(id === 'code' ? 'value' : 'Plain');
    await expect(page.locator('.rw-search output')).toContainText('1');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.productTest.app().reload());
    await expect(page.locator('.rw-modes')).toBeHidden();
    await expect(content).toHaveClass(/cm-lineWrapping/);
    expect(await page.evaluate(() => window.productTest.resourceTokens())).toEqual([]);
    expect(await page.evaluate(id => window.productTest.buffer(id).dirty, id)).toBe(false);
  }
  await expect(content).toHaveText('{"value":1}');
  await button('格式化源文').click();
  await expect(content).toContainText('"value": 1');
  await button('撤销').click();
  await expect(content).toHaveText('{"value":1}');
  await open(page, 'md');
  await expect(page.locator('.rw-modes')).toBeVisible();
  await expect(preview(page)).toHaveAttribute('aria-pressed', 'true');
});

test('fullscreen keeps the live source editor, search and cursor after editing code', async ({ page }) => {
  await open(page, 'code');
  const content = page.locator('.rw-source .cm-content');
  await content.fill('{"draft":2}');
  await page.getByRole('button', { name: '进入沉浸阅读模式', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.fullscreen().actual)).toBe(true);
  await expect(content).toBeVisible();
  await expect(content).toBeFocused();
  await expect(content).toHaveText('{"draft":2}');
  await expect(page.locator('.rw-preview')).toBeHidden();
  await page.keyboard.press('ControlOrMeta+f');
  await page.locator('.rw-search input[type=search]').fill('draft');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.workspace.editor.view.state.selection.main.from)).toBe(2);
  await page.getByRole('button', { name: '退出沉浸阅读模式', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.fullscreen().actual)).toBe(false);
  await expect(page.locator('.rw-toolbar')).toBeVisible();
  expect(await page.evaluate(() => window.productTest.app().editing!.workspace.editor.view.state.selection.main.from)).toBe(2);
});

for (const colorScheme of ['light', 'dark'] as const) test(`Markdown source and text/code editors share the same line numbers and reader background in ${colorScheme} mode`, async ({ page }) => {
  await page.emulateMedia({ colorScheme });
  await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
  await page.evaluate(() => {
    const value = 'x'.repeat(300);
    window.productTest.update('md', '# Example\n\n' + value + '\nline'.repeat(100));
    window.productTest.update('plain', `name: example\nvalue: ${value}`);
    window.productTest.update('code', JSON.stringify({ value }));
  });
  const gutter = async () => {
    const first = page.locator('.cm-lineNumbers .cm-gutterElement:visible').first();
    await expect(first).toHaveText('1');
    return first.evaluate(async number => {
      // Allow CodeMirror to measure the document padding and position its gutter.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const editor = number.closest('.cm-editor')!, frame = editor.getBoundingClientRect();
      const toolbar = document.querySelector('.rw-toolbar')!.getBoundingClientRect();
      const line = editor.querySelector('.cm-line')!, rect = number.getBoundingClientRect();
      const style = getComputedStyle(number), content = getComputedStyle(line), rail = getComputedStyle(number.closest('.cm-gutters')!);
      const scroller = editor.querySelector('.cm-scroller')!;
      scroller.scrollLeft = 100;
      const pinned = scroller.scrollLeft > 0 && number.getBoundingClientRect().left === rect.left;
      scroller.scrollLeft = 0;
      return {
        font: style.fontFamily, size: style.fontSize, height: style.lineHeight, color: style.color,
        contentSize: content.fontSize, contentHeight: content.lineHeight, foreground: content.color,
        background: rail.backgroundColor, editorBackground: getComputedStyle(editor).backgroundColor,
        border: rail.borderRight, align: style.textAlign,
        pinned, left: rect.left - frame.left, top: rect.top - toolbar.bottom, width: rect.width,
        gap: parseFloat(style.paddingRight) + line.getBoundingClientRect().left - rect.right + parseFloat(content.paddingLeft),
      };
    });
  };
  await open(page, 'md');
  const { surface, foreground } = await page.locator('.qf-md').evaluate(node => {
    const style = getComputedStyle(node);
    return { surface: style.backgroundColor, foreground: style.color };
  });
  await page.getByRole('button', { name: '源文', exact: true }).click();
  const source = await gutter();
  expect(source).toMatchObject({ background: surface, editorBackground: surface, foreground, pinned: true, align: 'right', gap: 16, top: 16 });
  await page.evaluate(() => window.productTest.app().editing!.workspace.editor.view.focus());
  await expect(page.locator('.cm-cursor').first()).toHaveCSS('border-left-color', foreground);
  expect(parseFloat(source.size)).toBe(parseFloat(source.contentSize) - 1);
  expect(source.height).toBe(source.contentHeight);
  await page.evaluate(async () => {
    window.productTest.update('md', '# Reloaded\n\n' + 'x'.repeat(300));
    await window.productTest.app().reload();
  });
  await expect(page.locator('.rw-source .cm-content')).toContainText('Reloaded');
  expect(await gutter()).toEqual(source);
  for (const id of ['plain', 'code']) {
    await open(page, id);
    expect(await gutter()).toEqual(source);
  }
  const otherScheme = colorScheme === 'light' ? 'dark' : 'light';
  await page.emulateMedia({ colorScheme: otherScheme });
  await expect(page.locator('html')).toHaveAttribute('data-theme', otherScheme);
  const switched = await gutter();
  expect(switched.background).not.toBe(source.background);
  expect(switched.foreground).not.toBe(source.foreground);
  await page.evaluate(() => window.productTest.app().activate('md'));
  await expect(page.locator('.rw-source')).toBeVisible();
  expect(await gutter()).toEqual(switched);
  await split(page).click();
  const splitSurface = await page.locator('.qf-md').evaluate(node => getComputedStyle(node).backgroundColor);
  await expect(page.locator('.rw-source .cm-editor')).toHaveCSS('background-color', splitSurface);
  await expect(page.locator('.rw-source .cm-gutters')).toHaveCSS('background-color', splitSurface);
  await expect(page.locator('.qf-md')).toHaveCSS('color', switched.foreground);
  await page.evaluate(() => {
    const { view } = window.productTest.app().editing!.workspace.editor;
    view.focus();
    view.dispatch({ selection: { anchor: 2, head: 7 } });
  });
  const selection = page.locator('.cm-selectionBackground').first();
  const before = await selection.evaluate(node => getComputedStyle(node).backgroundColor);
  await page.locator('.cm-editor').evaluate(node => (node as HTMLElement).style.setProperty('--accent', 'red'));
  await expect(selection).not.toHaveCSS('background-color', before);
});

test('source defaults to unwrapped horizontal scrolling and dims only while the preview owns focus', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('md', '# Long line\n\n' + 'word '.repeat(400)));
  await open(page, 'md'); await split(page).click();
  const source = page.locator('.rw-source'); await expect(source.locator('.cm-content')).not.toHaveClass(/cm-lineWrapping/);
  const firstLine = source.locator('.cm-line').first();
  await expect(source).toHaveCSS('opacity', '0.45');
  expect(await source.locator('.cm-scroller').evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
  await firstLine.click(); await expect(source).toHaveCSS('opacity', '1');
  await preview(page).click(); await split(page).click(); await expect(source).toHaveCSS('opacity', '0.45');
  await page.locator('.qf-md-preview h1').click(); await expect(source).toHaveCSS('opacity', '0.45');
  await firstLine.click(); await expect(source).toHaveCSS('opacity', '1');
  await open(page, 'html'); await split(page).click();
  await page.frameLocator('.html-reader').locator('body').click(); await expect(source).toHaveCSS('opacity', '0.45');
  await firstLine.click(); await expect(source).toHaveCSS('opacity', '1');
});

test('restored HTML wrap=true cannot re-enable wrapping after switching or reload, and split starts dimmed', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?restore-html-wrap'); await page.waitForFunction(() => !!window.productTest);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
  const source = page.locator('.rw-source'), content = source.locator('.cm-content'), scroller = source.locator('.cm-scroller');
  const assertUnwrapped = async () => {
    await expect(source).toBeVisible(); await expect(content).not.toHaveClass(/cm-lineWrapping/); await expect(content).toHaveCSS('white-space', 'pre');
    expect(await scroller.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    expect(await page.evaluate(() => window.productTest.app().editing!.workspace.editor.view.state.doc.lines)).toBe(1);
    expect(await page.evaluate(() => window.productTest.app().editing!.workspace.captureView())).toMatchObject({ kind: 'html', wrap: false });
  };
  await assertUnwrapped(); await expect(source).toHaveCSS('opacity', '0.45');
  await expect(page.locator('button[data-label="软换行"]')).toBeHidden();
  await scroller.evaluate(node => { node.scrollLeft = 500; }); expect(await scroller.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
  await source.locator('.cm-line').first().click(); await expect(source).toHaveCSS('opacity', '1');
  await page.evaluate(() => window.productTest.app().editing!.workspace.editor.setWrap(true)); await assertUnwrapped();
  await open(page, 'other'); await page.evaluate(() => window.productTest.app().activate('html')); await assertUnwrapped();
  await expect(source).toHaveCSS('opacity', '0.45');
  await page.evaluate(() => window.productTest.app().reload()); await assertUnwrapped();
  expect(await page.evaluate(() => window.productTest.buffer('html').dirty)).toBe(false);
  await source.screenshot({ path: test.info().outputPath('html-source-unwrapped.png') });
});

test('selected sidebar rows swap the unsaved dot for actions on hover and restore the dot and filename width afterward', async ({ page }) => {
  await open(page, 'md'); const row = page.locator('.doc-row[data-document-id="md"]');
  await split(page).click(); await page.locator('.rw-source .cm-content').click(); await page.keyboard.insertText('Draft ');
  await page.locator('.sidebar-toggle').click();
  await row.locator('.doc-activate').click(); await page.mouse.move(1100, 750);
  const hasDirtyDot = () => row.locator('.doc-activate').evaluate(node => getComputedStyle(node, '::after').content !== 'none');
  await expect.poll(hasDirtyDot).toBe(true);
  await expect(row.locator('.doc-actions')).toBeHidden(); const width = await row.locator('.filename-label').evaluate(node => node.clientWidth);
  await row.hover(); await expect(row.locator('.doc-actions')).toBeVisible();
  expect(await hasDirtyDot()).toBe(false);
  expect(await row.locator('.filename-label').evaluate(node => node.clientWidth)).toBeLessThan(width);
  await row.locator('.close-document').hover();
  expect(await hasDirtyDot()).toBe(false);
  await page.mouse.move(1100, 750); await expect(row.locator('.doc-actions')).toBeHidden();
  expect(await hasDirtyDot()).toBe(true);
  expect(await row.locator('.filename-label').evaluate(node => node.clientWidth)).toBe(width);
});

test('real Markdown link navigation returns through a chain of source files and preserves the source draft', async ({ page }) => {
  await page.evaluate(() => { window.productTest.update('md', '# Source\n\n[Next](other.md)'); window.productTest.update('other', '# Middle\n\n[Next](plain.txt)'); });
  await open(page, 'md'); await split(page).click(); await page.locator('.rw-source .cm-content').click(); await page.keyboard.press('Meta+End'); await page.keyboard.insertText('\n\nDraft retained');
  await expect(page.locator('.qf-md-preview')).toContainText('Draft retained');
  await page.locator('.qf-md-preview a').click(); await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await expect(linkBack(page, 'md.md')).toBeVisible();
  await page.locator('.qf-md-preview a').click(); await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('plain');
  await linkBack(page, 'other.md').click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await page.keyboard.press('Alt+ArrowLeft'); await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('md');
  expect(await page.evaluate(() => window.productTest.buffer('md').text)).toContain('Draft retained');
  await expect(page.locator('.link-back')).toBeHidden();
});

test('absolute Markdown links reveal the requested source line on each visit and map lines to preview paragraphs', async ({ page }) => {
  await page.evaluate(() => {
    window.productTest.update('md', '[First](</fixtures/code.json:220>) [Second](</fixtures/code.json:35>) [Notes](</fixtures/other.md:201>)');
    window.productTest.update('code', Array.from({ length: 300 }, (_, i) => `"line ${i + 1}"`).join('\n'));
    window.productTest.update('other', Array.from({ length: 200 }, (_, i) => `Paragraph ${i + 1}`).join('\n\n'));
  });
  await open(page, 'md');
  const follow = (name: string) => page.locator('.qf-md-preview').getByRole('link', { name, exact: true }).click();
  for (const [name, line] of [['First', 220], ['Second', 35]] as const) {
    await follow(name);
    await expect(page.locator('.rw-source .cm-line').filter({ hasText: `"line ${line}"` })).toBeInViewport();
    expect(await page.evaluate(() => {
      const { doc, selection } = window.productTest.app().editing!.workspace.editor.view.state;
      return doc.lineAt(selection.main.head).number;
    })).toBe(line);
    expect(await page.evaluate(() => window.productTest.buffer('code').dirty)).toBe(false);
    await linkBack(page, 'md.md').click();
  }
  await follow('Notes');
  await expect(page.locator('.qf-md-preview').getByText('Paragraph 101', { exact: true })).toBeInViewport();
  await linkBack(page, 'md.md').click();
  await expect(page.locator('.qf-md-preview a')).toHaveCount(3);
});

test('a parent-relative Markdown document link opens its target and returns to the source', async ({ page }) => {
  const [source, target] = await Promise.all([
    readFile(new URL('../fixtures/documents/parent-relative.md', import.meta.url), 'utf8'),
    readFile(new URL('../fixtures/documents/linked-reading-log.md', import.meta.url), 'utf8'),
  ]);
  await page.evaluate(({ source, target }) => { window.productTest.update('md', source); window.productTest.update('other', target); }, { source, target });
  await open(page, 'md'); await page.locator('.qf-md-preview').getByRole('link', { name: '实施追踪', exact: true }).last().click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await expect(page.locator('.qf-md-preview').getByRole('heading', { name: '阅读记录', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.buffer('other').text)).toBe(target);
  await linkBack(page, 'md.md').click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('md');
  await expect(page.locator('.qf-md-preview').getByRole('link', { name: '实施追踪', exact: true }).last()).toBeVisible();
});

test('document issues retain concrete reason, resource, code and operation details', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('html', '<h1>Body</h1><img src="https://example.invalid/image.png">'));
  await open(page, 'html'); await page.locator('.toolbar-end').getByRole('button', { name: /^文档异常/ }).click();
  const panel = page.getByRole('dialog', { name: '诊断', exact: true });
  await expect(panel).toContainText('https://example.invalid/image.png'); await expect(panel).toContainText('RESOURCE_REMOTE');
  await expect(panel).toContainText('远程资源不会自动联网加载'); await expect(panel).toContainText('html-reader');
});

test('keyboard focus never frames the document during or after fullscreen', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('md', '# Reading\n\n' + 'Paragraph.\n\n'.repeat(100)));
  await open(page, 'md');
  await split(page).click();
  const enter = page.locator('.fullscreen-toggle');
  await enter.press('Enter');
  const pane = page.locator('.qf-md-preview');
  await expect(pane).toBeFocused();
  await expect(pane).toHaveCSS('outline-style', 'none');
  await page.keyboard.press('PageDown');
  await expect.poll(() => pane.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(split(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(enter).toBeFocused();

  for (const [id, selector] of [['md', '.qf-md-preview'], ['pdf', '.qf-pdf-scroll'], ['html', '.html-reader']]) {
    if (id !== 'md') await open(page, id);
    await page.keyboard.press('Tab');
    const pane = page.locator(selector);
    await pane.focus();
    await expect(pane).toBeFocused();
    await expect(pane).toHaveCSS('outline-style', 'none');
  }
  await enter.focus();
  await expect(enter).toHaveCSS('outline-style', 'solid');
});

for (const id of ['pdf', 'html']) test(`Focus Mode accepts PageDown immediately in ${id}`, async ({ page }) => {
  if (id === 'html') await page.evaluate(() => window.productTest.update('html', '<p>Reading</p>'.repeat(100)));
  await open(page, id);
  await page.locator('.fullscreen-toggle').click();
  const pane = page.locator(id === 'pdf' ? '.qf-pdf-scroll' : 'iframe.html-reader');
  await expect(pane).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect.poll(() => id === 'pdf' ? pane.evaluate(node => node.scrollTop)
    : pane.contentFrame().locator('body').evaluate(() => window.scrollY)).toBeGreaterThan(200);
});

test('fullscreen has a floating exit button and restores the same editor and split layout', async ({ page }) => {
  await open(page, 'md'); await split(page).click();
  await page.evaluate(() => { (window as unknown as { experienceEditor: unknown }).experienceEditor = window.productTest.app().editing!.workspace.editor.view; });
  const enter = page.locator('.rw-toolbar-end').getByRole('button', { name: '进入沉浸阅读模式', exact: true });
  await expect(enter).toHaveAttribute('title', '进入沉浸阅读模式');
  await enter.click();
  const exit = page.getByRole('button', { name: '退出沉浸阅读模式', exact: true }); await expect(exit).toBeVisible();
  await expect(exit).toHaveAttribute('title', '退出沉浸阅读模式');
  await expect(exit).toHaveCSS('box-shadow', 'none');
  await expect(exit).toHaveCSS('border-top-width', '0px');
  await expect(exit.locator('svg')).toHaveCSS('width', '16px');
  const box = await exit.boundingBox(); expect(box!.x).toBeGreaterThan(1100); expect(box!.y).toBeLessThan(30);
  await exit.click(); await expect.poll(() => page.evaluate(() => window.productTest.fullscreen().actual)).toBe(false);
  await expect(split(page)).toHaveAttribute('aria-pressed', 'true'); await expect(exit).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as { experienceEditor: unknown }).experienceEditor === window.productTest.app().editing!.workspace.editor.view)).toBe(true);
});

test('HTML reference links offer return and closing the source removes the stale return action', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('html', '<h1>HTML source</h1><a href="other.md">Open reference</a>'));
  await open(page, 'html'); await page.frameLocator('.html-reader').getByRole('link', { name: 'Open reference' }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await linkBack(page, 'html.html').click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('html');
  await page.frameLocator('.html-reader').getByRole('link', { name: 'Open reference' }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await page.evaluate(() => window.productTest.app().close('html')); await expect(page.locator('.link-back')).toBeHidden();
});

test('a failed Markdown diagram exposes its rendering reason in document issue details', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('md', '# Broken diagram\n\n```mermaid\nflowchart LR\nA-->B\nclick A "https://example.invalid"\n```'));
  await open(page, 'md'); await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'error');
  await page.locator('.toolbar-end').getByRole('button', { name: /^文档异常/ }).click();
  const panel = page.getByRole('dialog', { name: '诊断', exact: true });
  await expect(panel).toContainText('DIAGRAM_ACTIVE_CONTENT'); await expect(panel).toContainText('不允许的链接');
  await expect(panel).toContainText('源文第'); await panel.screenshot({ path: test.info().outputPath('diagnostic-details.png') });
});
