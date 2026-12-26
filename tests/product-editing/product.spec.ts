import { test, expect, type Page } from '@playwright/test';
import type {} from './fixture';
const source = (page: Page) => page.locator('.rw-source .cm-content');
const markdownHighlightMatches = (page: Page) => page.evaluate(() => {
  const selection = window.getSelection()!, highlight = CSS.highlights.get('qf-markdown-selection');
  if (!highlight || highlight.size !== 1 || !selection.rangeCount || selection.isCollapsed) return false;
  const [painted] = highlight, selected = selection.getRangeAt(0);
  return document.querySelector('.qf-md-preview-content.qf-markdown-selection')?.contains(selected.commonAncestorContainer) &&
    painted.startContainer === selected.startContainer && painted.startOffset === selected.startOffset &&
    painted.endContainer === selected.endContainer && painted.endOffset === selected.endOffset;
});
async function open(page: Page, ids = ['md']) {
  await page.evaluate(ids => window.productTest.open(ids), ids);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
  if (ids[0] === 'pdf') return;
  const split = page.locator('.rw-modes').getByRole('button', { name: '双栏', exact: true });
  await split.waitFor({ state: 'visible' });
  if (await split.getAttribute('aria-pressed') !== 'true') await split.click();
}
async function append(page: Page, text: string) {
  await source(page).click(); await page.keyboard.press('Meta+End'); await page.keyboard.insertText(text);
}
async function buffer(page: Page, id = 'md') { return page.evaluate(id => window.productTest.buffer(id), id); }
const pageErrors = new WeakMap<Page, Error[]>();
test.afterEach(async ({ page }) => { expect(pageErrors.get(page) ?? []).toEqual([]); });
test.beforeEach(async ({ page }) => { const errors: Error[] = []; pageErrors.set(page, errors); page.on('pageerror', error => errors.push(error)); await page.goto('/tests/product-editing/fixture.html'); await page.waitForFunction(() => !!window.productTest); });

test('Select all stays inside the rendered Markdown in preview and split mode', async ({ page }) => {
  await page.evaluate(() => window.productTest.open(['md']));
  const content = page.locator('.qf-md-preview-content');
  await expect(content).toContainText('Original text.');
  await page.evaluate(() => window.productTest.command('view-outline'));
  await expect(page.locator('.floating-outline-list').getByRole('button', { name: 'Alpha' })).toBeVisible();
  const selected = () => content.evaluate(node => {
    const selection = window.getSelection()!;
    return {
      inside: node.contains(selection.anchorNode) && node.contains(selection.focusNode),
      text: selection.toString().replace(/\s+/g, ' ').trim(),
    };
  });
  const expected = { inside: true, text: 'Alpha Original text.' };
  await content.locator('p').click();
  await page.keyboard.press('ControlOrMeta+a');
  await expect.poll(selected).toEqual(expected);
  await expect.poll(() => markdownHighlightMatches(page)).toBe(true);

  await page.locator('.rw-modes').getByRole('button', { name: '双栏', exact: true }).click();
  await content.locator('p').click();
  await page.keyboard.press('ControlOrMeta+a');
  await expect.poll(selected).toEqual(expected);

  // A native Edit menu command can run without a DOM keydown.
  await content.locator('p').click();
  await page.evaluate(() => document.execCommand('selectAll'));
  await expect.poll(selected).toEqual(expected);
  await expect.poll(() => markdownHighlightMatches(page)).toBe(true);

  await page.locator('.sidebar-toggle').click();
  const search = page.getByRole('searchbox', { name: '搜索文件' });
  await search.fill('Alpha');
  await search.press('ControlOrMeta+a');
  expect(await search.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 5]);
});

test('Markdown highlights track a backwards drag, clear on click and release the previous document', async ({ page }) => {
  await page.evaluate(() => window.productTest.open(['md']));
  const content = page.locator('.qf-md-preview-content');
  await expect(content.locator('p')).toHaveText('Original text.');
  const start = (await content.locator('p').boundingBox())!, end = (await content.locator('h1').boundingBox())!;
  await page.mouse.move(start.x + 65, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + 2, end.y + end.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => markdownHighlightMatches(page)).toBe(true);
  expect(await page.evaluate(() => getSelection()?.toString())).toMatch(/Alpha\s+Orig/);
  await content.locator('p').click();
  const active = () => page.evaluate(() => CSS.highlights.has('qf-markdown-selection'));
  await expect.poll(active).toBe(false);
  await expect(content).not.toHaveClass(/qf-markdown-selection/);
  await page.keyboard.press('ControlOrMeta+a');
  await expect.poll(active).toBe(true);
  await page.evaluate(() => window.productTest.open(['other']));
  await expect(content.locator('h1')).toHaveText('Other');
  await expect.poll(active).toBe(false);
});

test('Markdown keeps native selection when custom highlights are unavailable', async ({ page }) => {
  await page.evaluate(() => {
    Object.defineProperty(window, 'Highlight', { value: undefined, configurable: true });
    return window.productTest.open(['md']);
  });
  const content = page.locator('.qf-md-preview-content');
  await content.locator('p').click();
  await page.keyboard.press('ControlOrMeta+a');
  expect(await page.evaluate(() => getSelection()?.toString().trim())).toMatch(/^Alpha\s+Original text\.$/);
  await expect(content).not.toHaveClass(/qf-markdown-selection/);
});

test('The reader supports CodeMirror and rendered Markdown selections', async ({ page, browserName }) => {
  const markdown = '# 选区\n\n```txt\n  first\n    second\n```\n';
  await page.evaluate(text => window.productTest.update('md', text), markdown);
  await open(page, ['other']);
  await open(page);
  await source(page).click();
  await page.keyboard.press('Meta+a');
  await expect.poll(() => page.evaluate(() => {
    const editor = window.productTest.app().editing!.workspace.editor;
    const { doc, selection } = editor.view.state;
    return { documentId: editor.documentId, text: doc.sliceString(selection.main.from, selection.main.to) };
  })).toEqual({ documentId: 'md', text: markdown });

  const code = page.locator('.rw-preview-root > div:not([inert]) .qf-md-preview pre code');
  await expect(code).toBeVisible();
  const rendered = await code.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return { text: selection.toString(), rects: range.getClientRects().length };
  });
  // WebKit includes the trailing newline in the rendered code selection.
  expect(rendered.text).toBe(browserName === 'webkit' ? '  first\n    second\n' : '  first\n    second');
  expect(rendered.rects).toBeGreaterThan(0);

  await page.evaluate(() => window.productTest.app().activate('other'));
  await expect(page.locator('.rw-preview-root').getByRole('heading', { name: 'Other', exact: true })).toBeVisible();
  await expect(code).toHaveCount(0);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
});

test('real text session keeps drafts, baseline and undo across switching and duplicate registration', async ({ page }) => {
  await open(page); const original = await buffer(page); await append(page, ' DRAFT');
  await open(page, ['other']); await page.evaluate(() => window.productTest.app().activate('md'));
  await expect(source(page)).toContainText('DRAFT');
  await page.evaluate(() => window.productTest.repeat('md')); await expect(source(page)).toContainText('DRAFT');
  expect((await buffer(page)).baseVersion).toBe(original.baseVersion);
  expect(await page.evaluate(() => window.productTest.counts().textReads)).toBe(2);
  expect(await page.evaluate(() => window.productTest.counts().transfers)).toBe(1);
  await source(page).click(); await page.evaluate(() => window.productTest.command('undo'));
  await expect.poll(async () => (await buffer(page)).text).toBe(original.text);
  expect((await buffer(page)).dirty).toBe(false);
});

test('save remains editable and repeated menu save serializes the latest content', async ({ page }) => {
  await open(page); await append(page, ' FIRST');
  const status = page.locator('.document-title .save-status');
  await expect(status).toHaveText('未保存');
  await page.evaluate(() => { window.productTest.holdCommit(true); window.productTest.command('save'); });
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.session.saves.isSaving('md'))).toBe(true);
  await append(page, ' SECOND'); await page.evaluate(() => window.productTest.command('save'));
  await page.evaluate(() => window.productTest.holdCommit(false));
  await expect.poll(async () => (await buffer(page)).dirty).toBe(false);
  await expect(status).toHaveText('已保存');
  expect(await page.evaluate(() => new TextDecoder().decode(new Uint8Array(window.productTest.disk('md'))))).toContain('FIRST SECOND');
  expect(await page.evaluate(() => window.productTest.counts().commits)).toBe(2);
});

test('title save status follows the active draft when typing during and after a save', async ({ page }) => {
  const status = page.locator('.document-title .save-status');
  await open(page);
  await append(page, ' FIRST');
  await page.evaluate(() => { window.productTest.holdCommit(true); window.productTest.command('save'); });
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.session.buffers.hasPendingSave('md'))).toBe(true);
  await append(page, ' SECOND');
  await page.evaluate(() => window.productTest.holdCommit(false));
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.session.saves.isSaving('md'))).toBe(false);
  await expect(status).toHaveText('未保存');
  await expect(page.locator('.rw-feedback')).toBeHidden();
  await open(page, ['other']);
  await expect(status).toBeHidden();
  await page.evaluate(() => window.productTest.app().activate('md'));
  await expect(status).toHaveText('未保存');
  await page.evaluate(() => window.productTest.command('save'));
  await expect(status).toHaveText('已保存');
  // Edit at the other end so adjacent typing cannot merge into one undo group.
  await source(page).click();
  await page.keyboard.press('Meta+Home');
  await page.keyboard.insertText('THIRD ');
  await expect(status).toHaveText('未保存');
  await page.evaluate(() => window.productTest.command('undo'));
  await expect.poll(async () => (await buffer(page)).dirty).toBe(false);
  await expect(status).toBeHidden();
});

test('dirty removal cancels without losing source; explicit discard releases the right registration', async ({ page }) => {
  await open(page); await append(page, ' DRAFT');
  await page.evaluate(() => { void window.productTest.app().close('md'); });
  await expect(page.getByRole('dialog')).toBeVisible(); await page.getByRole('button', { name: '取消', exact: true }).click();
  expect((await buffer(page)).dirty).toBe(true);
  await page.evaluate(() => { void window.productTest.app().close('md'); });
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().documents.length)).toBe(0);
  expect(await page.evaluate(() => window.productTest.counts().released)).toEqual(['md']);
});

test('File > Reload is unavailable while reading or without a document', async ({ page }) => {
  await page.evaluate(() => {
    Object.assign(window, { __TAURI_INTERNALS__: {
      async invoke(command: string, state: { reload: boolean }) {
        if (command === 'sync_file_menu') document.body.dataset.reloadEnabled = String(state.reload);
      },
    } });
    window.productTest.holdRead('md');
    return window.productTest.open(['md']);
  });
  const enabled = (value: boolean) => expect(page.locator('body')).toHaveAttribute('data-reload-enabled', String(value));
  await enabled(false);
  await page.evaluate(() => window.productTest.command('reload'));
  await page.evaluate(() => window.productTest.holdRead(null));
  await enabled(true);
  expect(await page.evaluate(() => window.productTest.counts().textReads)).toBe(1);
  await page.evaluate(() => window.productTest.command('close'));
  await enabled(false);
});

test('reload shortcuts protect unsaved text and cancel leaves the draft intact', async ({ page }) => {
  await open(page); await append(page, ' DRAFT'); const before = await buffer(page);
  for (const shortcut of ['Meta+r', 'Control+r']) {
    await page.keyboard.press(shortcut);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('md.md');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(await buffer(page)).toEqual(before);
  }
});

test('reload prepares before replacement and failed reads retain the dirty buffer and history', async ({ page }) => {
  await open(page); await append(page, ' DRAFT'); const before = await buffer(page);
  await page.evaluate(() => { window.productTest.failRead('md'); window.productTest.command('reload'); });
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.diagnostics.list('md').length)).toBeGreaterThan(0);
  await expect(page.locator('.missing-file-state')).toBeHidden();
  expect(await buffer(page)).toEqual(before);
  await source(page).click(); await page.evaluate(() => window.productTest.command('undo')); expect((await buffer(page)).dirty).toBe(false);
});

test('opening a missing reading-list file strikes through its name until a successful read or close', async ({ page }) => {
  await open(page, ['md', 'code', 'other']);
  const row = page.locator('[data-document-id="md"]');
  const opener = row.locator('.doc-activate');
  const filename = row.locator('.filename-text');
  const missing = page.locator('.missing-file-state');

  await page.evaluate(() => window.productTest.failRead('md'));
  await opener.click();
  await expect(filename).toHaveCSS('text-decoration-line', 'line-through');
  await expect(missing.getByRole('heading', { name: '找不到文件', exact: true })).toBeVisible();
  await expect(missing.getByRole('button', { name: '重新打开', exact: true })).toBeVisible();
  await expect(missing.getByRole('button', { name: '重新加载', exact: true })).toBeVisible();

  await page.locator('[data-document-id="other"] .doc-activate').click();
  await expect(missing).toBeHidden();
  await expect(filename).toHaveCSS('text-decoration-line', 'line-through');
  await page.evaluate(() => window.productTest.failRead(''));
  await opener.click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().documents.find(item => item.id === 'md')?.status)).toBe('ready');
  await expect(filename).toHaveCSS('text-decoration-line', 'none');

  await page.locator('[data-document-id="other"] .doc-activate').click();
  const missingRow = page.locator('[data-document-id="code"]');
  await page.evaluate(() => window.productTest.failRead('code'));
  await missingRow.locator('.doc-activate').click();
  await missing.getByRole('button', { name: '关闭文件', exact: true }).click();
  await expect(missingRow).toHaveCount(0);
  await expect(missing).toBeHidden();
  await expect(page.locator('[data-document-id="other"] .doc-activate')).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.productTest.counts().released)).toContain('code');
});

test('reopening a watched file that moved updates its pinned slot and document details', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?watch-files');
  await page.waitForFunction(() => !!window.productTest);
  const { reportId, notesId } = await page.evaluate(() => ({
    reportId: window.productTest.htmlPreviews.reportId, notesId: window.productTest.htmlPreviews.notesId,
  }));
  await open(page, ['other', reportId]);
  await page.evaluate(async id => {
    await window.productTest.app().pin('other');
    await window.productTest.app().pin(id);
  }, reportId);
  const row = page.locator(`.pinned [data-document-id="${reportId}"]`);
  const missing = page.locator('.missing-file-state');
  await expect.poll(() => page.evaluate(() => window.productTest.watchedId())).toBe(reportId);
  await page.evaluate(() => window.productTest.removeWatchedFile());
  await expect(row.locator('.filename-text')).toHaveCSS('text-decoration-line', 'line-through');
  await expect(missing).toBeVisible();
  await expect(row).toHaveAttribute('aria-posinset', '2');

  const reopen = missing.getByRole('button', { name: '重新打开', exact: true });
  await reopen.click();
  await expect.poll(() => page.evaluate(() => window.productTest.reselection().picked)).toEqual([reportId]);
  await expect(missing).toBeVisible();
  await expect(row).toHaveAttribute('aria-posinset', '2');
  await page.evaluate(id => window.productTest.chooseReplacement(id), notesId);
  await reopen.click();
  const replacement = page.locator(`.pinned [data-document-id="${notesId}"]`);
  await expect(replacement).toHaveAttribute('aria-posinset', '2');
  await expect(replacement.locator('.doc-activate')).toHaveAccessibleName(/notes\.md.*\/fixtures\/notes\.md/);
  await expect(replacement.locator('.filename-text')).toHaveCSS('text-decoration-line', 'none');
  await expect(page.locator('.document-title .filename-label')).toHaveAttribute('title', '/fixtures/notes.md');
  await expect(missing).toBeHidden();
  await expect(row).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.productTest.counts().released)).toContain(reportId);
});

test('file watching loads on demand and binds the latest selection', async ({ page }) => {
  let requested = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/src\/app\/external-update-coordinator\.ts(?:\?|$)/, async route => {
    requested = true;
    await gate;
    await route.continue();
  });
  try {
    await page.goto('/tests/product-editing/fixture.html?watch-files');
    await page.waitForFunction(() => !!window.productTest);
    expect(requested).toBe(false);
    const { reportId, notesId } = await page.evaluate(() => ({
      reportId: window.productTest.htmlPreviews.reportId, notesId: window.productTest.htmlPreviews.notesId,
    }));
    await page.evaluate(ids => window.productTest.open(ids), [notesId, reportId]);
    await expect.poll(() => requested).toBe(true);
    await page.locator(`[data-document-id="${notesId}"] .doc-activate`).click();
    await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe(notesId);
    expect(await page.evaluate(() => window.productTest.watchedDocuments())).toEqual([]);
    release();
    await expect.poll(() => page.evaluate(() => window.productTest.watchedDocuments())).toEqual([notesId]);
  } finally { release(); }
});

test('restored missing text stays struck through and can be reopened without a read lease', async ({ page }) => {
  await page.evaluate(() => sessionStorage.setItem('reading-entrypaths', JSON.stringify({ previous: 'md', missing: 'md' })));
  await page.reload();
  await page.waitForFunction(() => !!window.productTest);
  await page.locator('.sidebar-toggle').click();
  await expect(page.locator('[data-document-id="md"] .filename-text')).toHaveCSS('text-decoration-line', 'line-through');
  const missing = page.locator('.missing-file-state');
  await expect(missing.getByRole('heading', { name: '找不到文件', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.counts().textReads)).toBe(0);
  await page.evaluate(() => window.productTest.chooseReplacement('other'));
  await missing.getByRole('button', { name: '重新打开', exact: true }).click();
  await expect(page.locator('[data-document-id="other"] .doc-activate')).toBeFocused();
  await expect(missing).toBeHidden();
});

test('conflict requires a current overwrite choice and then commits the draft', async ({ page }) => {
  await open(page); await append(page, ' DRAFT');
  await page.evaluate(() => { window.productTest.update('md', '# External version'); window.productTest.command('save'); });
  await expect(page.getByRole('dialog')).toContainText('文件已在 QuickFile 外部更改');
  await page.getByRole('button', { name: '覆盖文件', exact: true }).click();
  await expect.poll(async () => (await buffer(page)).dirty).toBe(false);
  expect(await page.evaluate(() => new TextDecoder().decode(new Uint8Array(window.productTest.disk('md'))))).toContain('DRAFT');
});

test('unconfirmed save preserves drafts on cancel and permits explicitly discarding on exit', async ({ page }) => {
  await open(page); await append(page, ' DRAFT');
  await page.evaluate(() => { window.productTest.unknownSave(true); window.productTest.command('save'); });
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.session.saves.hasUncertainResult('md'))).toBe(true);
  await page.evaluate(() => { void window.productTest.app().close('md'); });
  await expect(page.getByRole('dialog')).toContainText('保存结果尚未确定');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  expect((await buffer(page)).dirty).toBe(true);
  expect(await page.evaluate(() => window.productTest.counts().released)).toEqual([]);
  await page.evaluate(() => { void window.productTest.app().requestClose('unknown-close'); });
  await expect(page.getByRole('dialog')).toContainText('保存结果尚未确定');
  expect(await page.evaluate(() => window.productTest.counts().finish)).not.toContain(true);
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.counts().finish)).toEqual([true]);
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.has('md'))).toBe(false);
  expect(await page.evaluate(() => new TextDecoder().decode(new Uint8Array(window.productTest.disk('md'))))).not.toContain('DRAFT');
});

test('reselect merge protects only removed source and preserves target draft and history', async ({ page }) => {
  await open(page, ['md']); await append(page, ' TARGET'); const target = await buffer(page);
  await open(page, ['other']); await append(page, ' SOURCE');
  await page.evaluate(() => { void window.productTest.reselect('md'); });
  await expect(page.getByRole('dialog')).toContainText('other.md');
  await page.getByRole('button', { name: /^(放弃修改|Discard Changes)$/ }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('md');
  await expect(source(page)).toContainText('TARGET'); expect(await buffer(page)).toEqual(target);
});

test('close freeze covers the async session boundary and cancellation restores editing', async ({ page }) => {
  await open(page); await append(page, ' DRAFT');
  await page.evaluate(() => { window.productTest.holdSession(true); window.productTest.failSession(true); void window.productTest.app().requestClose('close-freeze'); });
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  const rejected = await page.evaluate(() => {
    const buffers = window.productTest.app().editing!.session.buffers;
    return buffers.apply('md', { changes: { from: 0, insert: 'FORBIDDEN' } });
  });
  expect(rejected.accepted).toBe(false);
  await page.evaluate(() => window.productTest.holdSession(false));
  await expect(page.getByRole('button', { name: '取消退出', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '取消退出', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(false);
  expect((await buffer(page)).dirty).toBe(true);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
});

test('rendered fullscreen uses real readiness and restores the same source editor and mode', async ({ page }) => {
  await open(page); await source(page).click();
  await page.evaluate(() => { (window as unknown as { priorEditor: Element | null }).priorEditor = document.querySelector('.rw-source .cm-editor'); });
  await page.getByRole('button', { name: '进入沉浸阅读模式', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.fullscreen().actual)).toBe(true);
  await expect(page.locator('.rw-source')).toBeHidden(); await expect(page.locator('.sidebar')).toBeHidden();
  await page.keyboard.press('Escape'); await expect.poll(() => page.evaluate(() => window.productTest.fullscreen().actual)).toBe(false);
  await expect(source(page)).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { priorEditor: Element | null }).priorEditor === document.querySelector('.rw-source .cm-editor'))).toBe(true);
  expect(await page.evaluate(() => (() => { const view = window.productTest.snapshot().documents[0].viewState; return view.kind !== 'pdf' && view.mode; })())).toBe('split');
});

test('rapid navigation hides the prior source while ensure is slow and never captures its view into the pending document', async ({ page }) => {
  await open(page); await append(page, ' ALPHA');
  await page.getByRole('button', { name: '预览', exact: true }).click();
  await page.evaluate(() => { window.productTest.holdRead('other'); void window.productTest.open(['other']); });
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await expect(page.locator('.rw-empty')).toContainText('正在读取源文');
  expect(await page.evaluate(() => window.productTest.app().editing!.workspace.editor.documentId)).toBeUndefined();
  await page.evaluate(() => window.productTest.app().activate('md'));
  await page.evaluate(() => window.productTest.holdRead(null));
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
  const view = await page.evaluate(() => window.productTest.snapshot().documents.find(entry => entry.id === 'other')!.viewState);
  expect(view.kind !== 'pdf' && view.mode).toBe('preview');
  expect((await buffer(page)).text).toContain('ALPHA');
  await expect(page.getByRole('button', { name: '预览', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('menu and DOM history share one source transaction and ignore a normal form', async ({ page }) => {
  await open(page); const original = await buffer(page); await append(page, ' A');
  await page.waitForTimeout(520); await append(page, ' B');
  await page.keyboard.press('Meta+z'); await page.evaluate(() => window.productTest.command('undo'));
  expect((await buffer(page)).text).toContain(' A'); expect((await buffer(page)).text).not.toContain(' B');
  await page.waitForTimeout(260); await page.keyboard.press('Meta+Shift+z'); await page.evaluate(() => window.productTest.command('redo'));
  expect((await buffer(page)).text).toContain(' A B');
  await page.evaluate(() => { const input = document.createElement('input'); input.id = 'ordinary-input'; document.body.append(input); input.focus(); });
  const before = await buffer(page); await page.keyboard.insertText('ordinary'); await page.evaluate(() => window.productTest.command('undo'));
  expect(await buffer(page)).toEqual(before); expect(original.dirty).toBe(false);
});

test('controller defers switching until synthetic composition completes and preserves the draft', async ({ page }) => {
  await open(page, ['other', 'md']);
  await page.evaluate(() => {
    const editing = window.productTest.app().editing!;
    editing.session.buffers.beginComposition('md');
    editing.workspace.editor.view.dispatch({ changes: { from: 0, insert: '中文' } });
    void window.productTest.app().activate('other');
  });
  expect(await page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('md');
  expect(await page.evaluate(() => window.productTest.app().editing!.workspace.editor.documentId)).toBe('md');
  await page.evaluate(() => window.productTest.app().editing!.session.buffers.endComposition('md'));
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await page.evaluate(() => window.productTest.app().activate('md'));
  await expect(source(page)).toContainText('中文'); expect((await buffer(page)).dirty).toBe(true);
});

test('reading-list search refreshes confirmed disk saves while Cmd+F still searches the active source', async ({ page }) => {
  await page.evaluate(() => window.productTest.open(['other', 'md']));
  await page.getByRole('button', { name: '双栏', exact: true }).click();
  await append(page, ' UNIQUE_DRAFT_MARKER');
  const search = page.getByRole('searchbox', { name: '搜索文件' });
  const status = page.locator('.list-search-status');
  await search.fill('UNIQUE_DRAFT_MARKER');
  await expect.poll(() => page.evaluate(() => window.productTest.searched())).toEqual([['md', 'other']]);
  await expect(page.locator('.doc-row')).toHaveCount(0);
  await expect(source(page)).toContainText('UNIQUE_DRAFT_MARKER');
  await search.press('Meta+f');
  await expect(search).not.toBeFocused();
  await expect(page.locator('.rw-search input').first()).toBeFocused();
  await page.evaluate(async () => { await window.productTest.app().editing!.save('md'); });
  await expect(status).toHaveText('找到 1 个文件');
  await expect(page.locator('.doc-row')).toHaveAttribute('data-document-id', 'md');
  expect(await page.evaluate(() => window.productTest.searched().at(-1))).toEqual(['md']);
});

test('real preview find and PDF tools use committed capabilities through the lazy registry', async ({ page }) => {
  await open(page); await page.locator('.rw-modes').getByRole('button', { name: '预览', exact: true }).click();
  await page.evaluate(() => window.productTest.command('find'));
  const find = page.getByRole('searchbox', { name: '预览查找' });
  await find.fill('Original');
  await expect(page.locator('.qf-preview-find output')).toContainText('1');
  await find.press('ControlOrMeta+a');
  expect(await find.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart!, input.selectionEnd!))).toBe('Original');
  await page.getByRole('button', { name: '关闭查找', exact: true }).click();
  await open(page, ['pdf']);
  for (const name of ['查找', '上一页', '下一页', '缩小', '放大', '适合宽度', '适合整页', 'PDF 缩放']) {
    await expect(page.locator('.rw-toolbar').getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: '跳转 PDF 页码', exact: true })).toContainText('1');
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(page.getByRole('button', { name: '跳转 PDF 页码', exact: true })).toContainText('2');
  expect(await page.locator('.qf-pdf-controls').isVisible()).toBe(false);
});

test('failed native finish keeps the closing gate and canceling preserves the draft', async ({ page }) => {
  await open(page); const original = await buffer(page);
  const disk = await page.evaluate(() => window.productTest.disk('md'));
  await append(page, ' DRAFT'); const before = await buffer(page);
  await page.evaluate(() => { window.productTest.failFinish(true); window.productTest.nativeClose('finish-failure'); });
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(page.getByRole('button', { name: '取消退出', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.finishAttempts())).toEqual([{ id: 'finish-failure', exit: true }]);
  expect(await page.evaluate(() => window.productTest.closeGate())).toMatchObject({ pending: 'finish-failure', allowed: false });
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  expect(await buffer(page)).toEqual(before);
  await page.evaluate(() => window.productTest.failFinish(false));
  await page.getByRole('button', { name: '取消退出', exact: true }).click();
  await expect(page.locator('.exit-panel')).toBeHidden();
  await expect(source(page)).toContainText('Original');
  await expect(source(page)).toContainText('DRAFT');
  expect(await buffer(page)).toEqual(before);
  expect(await page.evaluate(() => window.productTest.closeGate())).toMatchObject({ pending: null, canceled: ['finish-failure'], allowed: false });
  expect(await page.evaluate(() => window.productTest.counts())).toMatchObject({ textReads: 1, baselineReleaseCalls: 0, finish: [false] });
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(false);
  await source(page).click(); await page.evaluate(() => window.productTest.command('undo'));
  await expect.poll(() => buffer(page)).toMatchObject({ text: original.text, dirty: false, baseVersion: original.baseVersion });
  await append(page, ' EDITABLE'); const next = await buffer(page);
  expect(next.text).toContain('EDITABLE');

  // A new request needs a fresh grant. Even that grant must wait for native acceptance.
  await page.clock.install();
  await page.evaluate(() => { window.productTest.holdNativeCommit(true); window.productTest.nativeClose('finish-again'); });
  await expect(page.getByRole('dialog')).toContainText('md.md');
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.closeGate())).toMatchObject({ pending: 'finish-again', held: 1, allowed: false });
  expect(await buffer(page)).toEqual(next);
  expect(await page.evaluate(base => window.productTest.hasBaseline(base), next.baseVersion)).toBe(true);
  await page.evaluate(() => { window.productTest.holdBaselineRelease(true); window.productTest.releaseNativeCommits(); });
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.session.buffers.list())).toEqual([]);
  expect(await page.evaluate(() => window.productTest.closeGate())).toMatchObject({ pending: null, allowed: true });
  expect(await page.evaluate(() => window.productTest.counts())).toMatchObject({ finish: [false, true], baselineReleaseCalls: 1, commits: 0 });
  await page.clock.runFor(6100);
  await expect(page.locator('.exit-panel')).toContainText('正在关闭');
  await expect(page.locator('.exit-actions button')).toHaveCount(0);
  await page.evaluate(() => window.productTest.holdBaselineRelease(false));
  await expect.poll(() => page.evaluate(base => window.productTest.hasBaseline(base), next.baseVersion)).toBe(false);
  expect(await page.evaluate(() => window.productTest.finishAttempts())).toEqual([
    { id: 'finish-failure', exit: true }, { id: 'finish-failure', exit: false }, { id: 'finish-again', exit: true },
  ]);
  expect(await page.evaluate(() => window.productTest.disk('md'))).toEqual(disk);
});

test('editing and saving respect manual order until a system open returns to the draft', async ({ page }) => {
  await open(page, ['other', 'md']);
  const order = () => page.evaluate(() => window.productTest.snapshot().order.readingIds);
  await page.evaluate(() => window.productTest.app().move({ documentId: 'md', targetGroup: 'reading', beforeId: null }));
  await append(page, ' SAVED');
  await page.evaluate(() => window.productTest.command('save'));
  await expect.poll(async () => (await buffer(page)).dirty).toBe(false);
  expect(await order()).toEqual(['other', 'md']);
  await append(page, ' RETAIN');
  const draft = await buffer(page);
  await open(page, ['other']);
  await page.evaluate(() => window.productTest.systemOpen(['md']));
  await expect.poll(order).toEqual(['md', 'other']);
  await expect(source(page)).toContainText('RETAIN');
  expect(await buffer(page)).toEqual(draft);
});

test('system queue ACK waits for dirty baseline ownership and keeps the draft', async ({ page }) => {
  await open(page); await append(page, ' RETAIN'); const before = await buffer(page);
  await page.evaluate(() => { window.productTest.holdTransfer(true); window.productTest.systemOpen(['md']); });
  await expect.poll(() => page.evaluate(() => window.productTest.counts().transfers)).toBe(1);
  expect(await page.evaluate(() => window.productTest.queue())).toBe(1);
  expect(await buffer(page)).toEqual(before);
  await page.evaluate(() => window.productTest.holdTransfer(false));
  await expect.poll(() => page.evaluate(() => window.productTest.queue())).toBe(0);
  await expect(source(page)).toContainText('RETAIN'); expect(await page.evaluate(() => window.productTest.counts().textReads)).toBe(1);
});

test('a system batch that arrives after a newer sidebar arrow keeps ownership without stealing active selection', async ({ page }) => {
  await open(page, ['md', 'other']);
  await page.evaluate(() => { window.productTest.holdSystemList(true); window.productTest.systemOpen(['code']); });
  await page.waitForTimeout(50);
  await page.evaluate(() => window.productTest.app().navigateAdjacent('next'));
  expect(await page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('md');
  await page.evaluate(() => window.productTest.holdSystemList(false));
  await expect.poll(() => page.evaluate(() => window.productTest.queue())).toBe(0);
  expect(await page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('md');
  expect(await page.evaluate(() => window.productTest.snapshot().documents.some(entry => entry.id === 'code'))).toBe(true);
});

test('two queued native registrations use the latest real owner before ACK and preserve first-seen order', async ({ page }) => {
  await open(page); await append(page, ' KEEP'); const before = await buffer(page);
  await page.evaluate(() => { window.productTest.holdSystemList(true); window.productTest.systemOpen(['md']); window.productTest.systemOpen(['md', 'other']); });
  await page.evaluate(() => window.productTest.holdSystemList(false));
  await expect.poll(() => page.evaluate(() => window.productTest.queue())).toBe(0);
  expect(await buffer(page)).toEqual(before);
  expect(await page.evaluate(() => window.productTest.counts().transfers)).toBe(1);
  expect(await page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().order.readingIds)).toEqual(['other', 'md']);
});

test('failed fullscreen exit retains the system queue head until the real exit can succeed', async ({ page }) => {
  await open(page); await page.getByRole('button', { name: '进入沉浸阅读模式', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.fullscreen().actual)).toBe(true);
  await page.evaluate(() => { window.productTest.failFullscreenExit(true); window.productTest.systemOpen(['code']); });
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.productTest.queue())).toBe(1);
  expect(await page.evaluate(() => window.productTest.snapshot().documents.some(entry => entry.id === 'code'))).toBe(false);
  await page.evaluate(() => { window.productTest.failFullscreenExit(false); window.productTest.retrySystem(); });
  await expect.poll(() => page.evaluate(() => window.productTest.queue())).toBe(0);
  expect(await page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('code');
});

test('conflict reload grants discard only to the version shown and completes without a duplicate prompt', async ({ page }) => {
  await open(page); await append(page, ' DRAFT');
  await page.evaluate(() => { window.productTest.update('md', '# External reload'); window.productTest.command('save'); });
  await expect(page.getByRole('dialog')).toContainText('文件已在 QuickFile 外部更改');
  await page.getByRole('button', { name: '重新加载', exact: true }).last().click();
  await expect.poll(async () => (await buffer(page)).text).toBe('# External reload');
  await expect(page.getByRole('dialog')).toHaveCount(0); expect((await buffer(page)).dirty).toBe(false);
});

test('fullscreen preparation follows the latest source revision while preview is pending', async ({ page }) => {
  await open(page); await append(page, ' FIRST');
  await page.getByRole('button', { name: '进入沉浸阅读模式', exact: true }).click();
  await page.evaluate(() => { const view = window.productTest.app().editing!.workspace.editor.view; view.dispatch({ changes: { from: view.state.doc.length, insert: ' LATEST' } }); });
  await expect.poll(() => page.evaluate(() => window.productTest.fullscreen().actual)).toBe(true);
  await expect(page.locator('.rw-preview-root')).toContainText('LATEST');
  await page.keyboard.press('Escape'); await expect.poll(() => page.evaluate(() => window.productTest.fullscreen().actual)).toBe(false);
});

test('canceling quit after an earlier queued removal resumes the latest active dirty source', async ({ page }) => {
  await open(page, ['md']); await append(page, ' KEEP');
  await open(page, ['other']); await append(page, ' REMOVE');
  await page.evaluate(() => { void window.productTest.app().close('other'); });
  await expect(page.getByRole('dialog')).toContainText('other.md');
  await page.evaluate(() => { void window.productTest.app().requestClose('queued-close'); });
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('md.md');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('md');
  await expect(source(page)).toContainText('KEEP'); await expect(source(page)).not.toContainText('REMOVE');
  expect((await buffer(page)).dirty).toBe(true);
  expect(await page.evaluate(() => window.productTest.snapshot().documents.some(entry => entry.id === 'other'))).toBe(false);
});

test('cancel ACK loss retries the same idempotent native cancellation before restoring dirty editing', async ({ page }) => {
  await open(page); await append(page, ' KEEP'); const before = await buffer(page);
  await page.evaluate(() => { window.productTest.cancelReply('reject'); window.productTest.nativeClose('cancel-ack-loss'); });
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('button', { name: '取消退出', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  expect(await page.evaluate(() => window.productTest.closeGate()!.pending)).toBeNull();
  await page.getByRole('button', { name: '取消退出', exact: true }).click();
  await expect(page.locator('.exit-panel')).toBeHidden(); expect(await buffer(page)).toEqual(before);
  expect(await page.evaluate(() => window.productTest.finishAttempts())).toEqual([
    { id: 'cancel-ack-loss', exit: false }, { id: 'cancel-ack-loss', exit: false },
  ]);
  await append(page, ' EDITABLE'); expect((await buffer(page)).text).toContain('EDITABLE');
});

test('unexecuted hung native commit exposes recovery; confirmed cancel fences its late true', async ({ page }) => {
  await open(page); await append(page, ' DISCARD'); await page.clock.install();
  await page.evaluate(() => { window.productTest.holdNativeCommit(true); window.productTest.nativeClose('commit-no-reply'); });
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.closeGate()!.held)).toBe(1);
  await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '重试关闭', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  expect(await page.evaluate(() => window.productTest.closeGate()!.allowed)).toBe(false);
  await page.getByRole('button', { name: '取消退出', exact: true }).click();
  await expect(page.locator('.exit-panel')).toBeHidden(); await expect(source(page)).toContainText('Original');
  await page.evaluate(() => window.productTest.releaseNativeCommits());
  expect(await page.evaluate(() => window.productTest.closeGate()!.allowed)).toBe(false);
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(false);
});

test('a new native gate after a lost cancellation ACK replaces the stale recovery identity', async ({ page }) => {
  await open(page); await append(page, ' KEEP');
  await page.evaluate(() => { window.productTest.cancelReply('reject'); window.productTest.nativeClose('old-cancel'); });
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('button', { name: '取消退出', exact: true })).toBeVisible();
  await page.evaluate(() => window.productTest.nativeClose('new-cancel'));
  await page.getByRole('button', { name: '取消退出', exact: true }).click();
  await expect(page.locator('.exit-panel')).toBeHidden(); expect((await buffer(page)).text).toContain('KEEP');
  expect(await page.evaluate(() => window.productTest.closeGate()!.canceled)).toEqual(['old-cancel', 'new-cancel']);
});

test('disk check recovers a native commit receipt and retains newer edits', async ({ page }) => {
  await open(page); await append(page, ' SAVED');
  await page.evaluate(() => { window.productTest.loseCommitResult(true); window.productTest.command('save'); });
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.session.saves.hasUncertainResult('md'))).toBe(true);
  await append(page, ' NEWER');
  await page.getByRole('button', { name: /文档异常/ }).click();
  await page.getByRole('button', { name: '检查保存状态', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.session.saves.hasUncertainResult('md'))).toBe(false);
  expect((await buffer(page)).dirty).toBe(true); expect((await buffer(page)).text).toContain('NEWER');
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.hasPendingSave('md'))).toBe(false);
  expect(await page.evaluate(() => window.productTest.counts().textReads)).toBe(1);
  await page.evaluate(() => { window.productTest.loseCommitResult(false); window.productTest.command('save'); });
  await expect.poll(async () => (await buffer(page)).dirty).toBe(false);
  expect(await page.evaluate(() => new TextDecoder().decode(new Uint8Array(window.productTest.disk('md'))))).toContain('NEWER');
});

test('a late no-reply cancellation timeout cannot reopen a newer gate that was already canceled', async ({ page }) => {
  await open(page); await append(page, ' KEEP'); await page.clock.install();
  await page.evaluate(() => { window.productTest.cancelReply('hang'); window.productTest.nativeClose('late-cancel'); });
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.closeGate()!.canceled)).toEqual(['late-cancel']);
  await page.evaluate(() => window.productTest.nativeClose('new-gate'));
  await page.getByRole('button', { name: '取消退出', exact: true }).click();
  await expect(page.locator('.exit-panel')).toBeHidden();
  await page.clock.runFor(6100);
  await expect(page.locator('.exit-panel')).toBeHidden(); expect((await buffer(page)).text).toContain('KEEP');
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(false);
});

test('disk check honours a native conflict for an external file with the same bytes', async ({ page }) => {
  await open(page); const initial = await buffer(page); await append(page, ' SAME-BYTES');
  await page.evaluate(() => { window.productTest.unknownSave(true); window.productTest.command('save'); });
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.session.saves.hasUncertainResult('md'))).toBe(true);
  await page.evaluate(() => window.productTest.externalReplacementOfPendingSave('md'));
  await page.getByRole('button', { name: /文档异常/ }).click();
  await page.getByRole('button', { name: '检查保存状态', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('文件已在 QuickFile 外部更改');
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.hasPendingSave('md'))).toBe(false);
  expect(await buffer(page)).toMatchObject({ dirty: true, baseVersion: initial.baseVersion });
  await page.getByRole('dialog').getByRole('button', { name: '重新加载', exact: true }).click();
  await expect.poll(async () => (await buffer(page)).dirty).toBe(false);
  expect((await buffer(page)).text).toContain('SAME-BYTES');
  expect((await buffer(page)).baseVersion).not.toBe(initial.baseVersion);
});

test('reload can end an unconfirmed save after explicit discard', async ({ page }) => {
  await open(page); const initial = await buffer(page); await append(page, ' DRAFT');
  await page.evaluate(() => { window.productTest.unknownSave(true); window.productTest.command('save'); });
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.session.saves.hasUncertainResult('md'))).toBe(true);
  await page.evaluate(() => { void window.productTest.app().reload(); });
  await expect(page.getByRole('dialog')).toContainText('保存结果尚未确定');
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect.poll(async () => (await buffer(page)).dirty).toBe(false);
  expect((await buffer(page)).text).toBe(initial.text);
});

test('PRODUCT-004: post-commit baseline release has a bounded retry state and late cleanup cannot exit after cancellation', async ({ page }) => {
  await open(page); const current = await buffer(page);
  // Keep a real, unadopted read alive until after precommit. The active baseline
  // belongs to the frozen buffer until native quit succeeds.
  const prepared = await page.evaluateHandle(() =>
    window.productTest.app().editing!.session.prepareReload('md', window.productTest.snapshot().generation + 1));
  const oldBaseline = await prepared.evaluate(input => input.baseVersion);
  expect(oldBaseline).not.toBe(current.baseVersion);
  await page.clock.install();
  await page.evaluate(() => { window.productTest.holdReaderClear(true); window.productTest.nativeClose('release-no-reply'); });
  await expect.poll(() => page.evaluate(() => window.productTest.counts().readerClearCalls)).toBe(1);
  await prepared.evaluate(input => {
    window.productTest.holdBaselineRelease(true);
    window.productTest.app().editing!.session.releasePrepared(input);
    window.productTest.holdReaderClear(false);
  });
  await prepared.dispose();
  await expect.poll(() => page.evaluate(() => window.productTest.counts().ownershipFlushCalls)).toBe(2);
  await expect.poll(() => page.evaluate(() => window.productTest.counts().baselineReleaseCalls)).toBe(1);
  expect(await buffer(page)).toEqual(current);
  await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '重试关闭', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([]);
  await page.getByRole('button', { name: '重试关闭', exact: true }).click(); await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '取消退出', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.counts().baselineReleaseCalls)).toBe(1);
  expect(await page.evaluate(() => window.productTest.counts().readerClearCalls)).toBe(1);
  await page.getByRole('button', { name: '取消退出', exact: true }).click();
  await expect(page.locator('.exit-panel')).toBeHidden(); await expect(source(page)).toContainText('Original');
  const restored = await buffer(page); expect(restored.baseVersion).not.toBe(oldBaseline);
  expect(restored).toEqual(current);
  expect(await page.evaluate(base => window.productTest.hasBaseline(base), oldBaseline)).toBe(true);
  await append(page, ' RESTORED'); const draft = await buffer(page);
  await page.evaluate(() => window.productTest.holdBaselineRelease(false));
  await expect.poll(() => page.evaluate(base => window.productTest.hasBaseline(base), oldBaseline)).toBe(false);
  await page.clock.runFor(10000);
  expect(await buffer(page)).toEqual(draft);
  expect(await page.evaluate(base => window.productTest.hasBaseline(base), restored.baseVersion)).toBe(true);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
  expect(await page.evaluate(() => window.productTest.finishAttempts())).toEqual([{ id: 'release-no-reply', exit: false }]);
  expect(await page.evaluate(() => window.productTest.closeGate()!.allowed)).toBe(false);
});

test('PRODUCT-004: a subsequent close still waits for an old unresolved baseline release after confirmed cancellation', async ({ page }) => {
  await open(page); const oldBaseline = (await buffer(page)).baseVersion;
  await page.evaluate(() => {
    window.productTest.holdBaselineRelease(true);
    window.productTest.update('md', '# Original revised on disk');
    return window.productTest.app().reload();
  });
  await expect(source(page)).toContainText('Original revised on disk');
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
  await expect.poll(() => page.evaluate(() => window.productTest.counts().baselineReleaseCalls)).toBe(1);
  const current = await buffer(page); expect(current.baseVersion).not.toBe(oldBaseline);
  await page.clock.install();
  await page.evaluate(() => window.productTest.nativeClose('old-release'));
  await expect.poll(() => page.evaluate(() => window.productTest.counts().ownershipFlushCalls)).toBe(1);
  await page.clock.runFor(6100); await page.getByRole('button', { name: '取消退出', exact: true }).click();
  await expect(page.locator('.exit-panel')).toBeHidden(); await expect(source(page)).toContainText('Original');
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
  const restored = await buffer(page); expect(restored).toEqual(current);
  expect(await page.evaluate(base => window.productTest.hasBaseline(base), oldBaseline)).toBe(true);
  await page.evaluate(() => window.productTest.nativeClose('retry-still-unresolved'));
  await expect.poll(() => page.evaluate(() => window.productTest.counts().ownershipFlushCalls)).toBe(2);
  await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '重试保存', exact: true })).toBeVisible();
  expect(await buffer(page)).toEqual(restored);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  await page.getByRole('button', { name: '取消退出', exact: true }).click();
  await expect(page.locator('.exit-panel')).toBeHidden();
  await page.evaluate(() => window.productTest.holdBaselineRelease(false));
  await expect.poll(() => page.evaluate(base => window.productTest.hasBaseline(base), oldBaseline)).toBe(false);
  await page.clock.runFor(10000);
  expect(await page.evaluate(base => window.productTest.hasBaseline(base), current.baseVersion)).toBe(true);
  expect(await buffer(page)).toEqual(current);
  expect(await page.evaluate(() => window.productTest.counts())).toMatchObject({ finish: [false, false], baselineReleaseCalls: 1, readerClearCalls: 0 });
  expect(await page.evaluate(() => window.productTest.finishAttempts())).toEqual([
    { id: 'old-release', exit: false }, { id: 'retry-still-unresolved', exit: false },
  ]);
  expect(await page.evaluate(() => window.productTest.closeGate()!.allowed)).toBe(false);
});

for (const boundary of ['reader-clear', 'resource-close'] as const) test(`PRODUCT-004: ${boundary} no reply keeps cancellation frozen until the same clear finishes`, async ({ page }) => {
  await open(page); const before = await buffer(page);
  const oldResources = await page.evaluate(() => window.productTest.resourceTokens());
  expect(oldResources).toHaveLength(1);
  await page.clock.install();
  await page.evaluate(boundary => {
    if (boundary === 'reader-clear') window.productTest.holdReaderClear(true); else window.productTest.holdResourceClose(true);
    window.productTest.nativeClose('host-clear-no-reply');
  }, boundary);
  await expect.poll(() => page.evaluate(() => window.productTest.counts().readerClearCalls)).toBe(1);
  if (boundary === 'resource-close') await expect.poll(() => page.evaluate(() => window.productTest.counts().resourceCloseCalls)).toBe(1);
  await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '取消退出', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([]);
  await page.getByRole('button', { name: '取消退出', exact: true }).click(); await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '重试恢复', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  expect(await buffer(page)).toEqual(before);
  expect(await page.evaluate(() => window.productTest.resourceTokens())).toEqual(oldResources);
  expect(await page.evaluate(() => window.productTest.closeGate())).toMatchObject({ pending: null, canceled: ['host-clear-no-reply'], allowed: false });
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
  // Retry while cleanup is still held. A queued click from the previous
  // prompt must not start another wait or extend the six-second deadline.
  const retry = page.getByRole('button', { name: '重试恢复', exact: true });
  const stale = await page.getByRole('button', { name: boundary === 'reader-clear' ? '重试恢复' : '取消退出', exact: true }).elementHandle();
  await retry.click();
  const panel = page.locator('.exit-panel');
  await expect(panel).toContainText('已取消退出，正在准备恢复编辑');
  await expect(panel.getByRole('button')).toHaveCount(0);
  await page.clock.runFor(3000);
  await stale.evaluate(button => (button as HTMLButtonElement).click());
  await stale.dispose();
  await page.clock.runFor(3100);
  expect(await retry.isVisible()).toBe(true);
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  await page.evaluate(boundary => { if (boundary === 'reader-clear') window.productTest.holdReaderClear(false); else window.productTest.holdResourceClose(false); }, boundary);
  await expect.poll(() => page.evaluate(() => window.productTest.counts().resourcesClosed)).toBe(1);
  expect(await page.evaluate(() => window.productTest.resourceTokens())).toEqual([]);
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  await page.evaluate(() => window.productTest.failFinish(true));
  await retry.click();
  await expect(page.locator('.exit-panel')).toBeHidden(); await expect(source(page)).toContainText('Original');
  expect(await buffer(page)).toEqual(before);
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(false);
  await append(page, ' CURRENT'); const current = await buffer(page);
  expect(current.text).toContain('CURRENT');
  await page.clock.runFor(10000); expect(await buffer(page)).toEqual(current);
  expect(await page.evaluate(() => window.productTest.counts())).toMatchObject({
    readerClearCalls: 1, resourceCloseCalls: 1, resourcesOpened: 2, textReads: 1, baselineReleaseCalls: 0,
  });
  expect(await page.evaluate(() => window.productTest.resourceTokens())).toHaveLength(1);
  expect(await page.evaluate(() => window.productTest.resourceTokens())).not.toEqual(oldResources);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
  expect(await page.evaluate(() => window.productTest.finishAttempts())).toEqual([{ id: 'host-clear-no-reply', exit: false }]);
  expect(await page.evaluate(() => window.productTest.closeGate()!.allowed)).toBe(false);
});

test('PRODUCT-004: hung initial reader preparation has recovery and cannot close after the old read arrives', async ({ page }) => {
  await open(page); await append(page, ' RETAIN'); const original = await buffer(page); await page.clock.install();
  await page.evaluate(() => { window.productTest.holdSystemList(true); window.productTest.systemOpen(['other']); void window.productTest.app().activate('md'); window.productTest.holdSystemList(false); });
  await expect.poll(() => page.evaluate(() => window.productTest.queue())).toBe(0);
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.has('other'))).toBe(false);
  await page.evaluate(() => { window.productTest.holdRead('other'); void window.productTest.app().activate('other'); });
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await expect.poll(() => page.evaluate(() => window.productTest.counts().textReads)).toBe(2);
  await page.evaluate(() => window.productTest.nativeClose('reader-preparation'));
  await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '取消退出', exact: true })).toBeVisible();
  expect(await buffer(page)).toEqual(original);
  await page.getByRole('button', { name: '取消退出', exact: true }).click(); await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '重试恢复', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
  await page.evaluate(() => window.productTest.holdRead(null));
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.has('other'))).toBe(false);
  expect(await page.evaluate(() => window.productTest.counts().baselineReleaseCalls)).toBe(1);
  await page.evaluate(() => { window.productTest.update('other', '# Other\n\nSecond document. Fresh after cancellation.\n'); });
  await page.getByRole('button', { name: '重试恢复', exact: true }).click();
  await expect(page.locator('.exit-panel')).toBeHidden();
  await expect(page.locator('.qf-md-preview-content')).toContainText('Second document. Fresh after cancellation.');
  await expect(page.locator('.rw-modes').getByRole('button', { name: '预览', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.rw-modes').getByRole('button', { name: '双栏', exact: true }).click();
  await expect(source(page)).toContainText('Second document');
  await append(page, ' RESUMED');
  await page.clock.runFor(10000);
  expect((await buffer(page, 'other')).text).toContain('RESUMED');
  await page.evaluate(() => window.productTest.app().activate('md'));
  await expect(source(page)).toContainText('RETAIN');
  expect(await buffer(page)).toEqual(original);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
  expect(await page.evaluate(() => window.productTest.finishAttempts())).toEqual([{ id: 'reader-preparation', exit: false }]);
  expect(await page.evaluate(() => window.productTest.closeGate()!.allowed)).toBe(false);
});

test('PRODUCT-004: a hung registration operation has bounded recovery and cannot resume an old close after transfer ACK', async ({ page }) => {
  await open(page); await append(page, ' KEEP'); const before = await buffer(page); await page.clock.install();
  await page.evaluate(() => { window.productTest.holdTransfer(true); void window.productTest.repeat('md'); });
  await expect.poll(() => page.evaluate(() => window.productTest.counts().transfers)).toBe(1);
  await page.evaluate(() => window.productTest.nativeClose('operations-preparation'));
  await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '取消退出', exact: true })).toBeVisible();
  expect(await buffer(page)).toEqual(before);
  await page.getByRole('button', { name: '取消退出', exact: true }).click(); await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '重试恢复', exact: true })).toBeVisible();
  await page.evaluate(() => window.productTest.holdTransfer(false));
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
  await page.getByRole('button', { name: '重试恢复', exact: true }).click(); await expect(page.locator('.exit-panel')).toBeHidden();
  await page.clock.runFor(10000); expect(await buffer(page)).toEqual(before);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
});

test('PRODUCT-004: a late precommit ownership result cannot call session flush or lifecycle commit after cancellation', async ({ page }) => {
  await open(page); const before = await buffer(page); await page.clock.install();
  await page.evaluate(() => { window.productTest.holdOwnershipFlush(true); window.productTest.nativeClose('precommit-ownership'); });
  await expect.poll(() => page.evaluate(() => window.productTest.counts().ownershipFlushCalls)).toBe(1);
  await page.clock.runFor(6100); await expect(page.getByRole('button', { name: '取消退出', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.counts().controllerFlushCalls)).toBe(0);
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  await page.getByRole('button', { name: '取消退出', exact: true }).click(); await expect(page.locator('.exit-panel')).toBeHidden();
  await page.evaluate(() => window.productTest.holdOwnershipFlush(false)); await page.clock.runFor(10000);
  expect(await page.evaluate(() => window.productTest.counts().controllerFlushCalls)).toBe(0);
  expect(await buffer(page)).toEqual(before);
  expect(await page.evaluate(() => window.productTest.counts().baselineReleaseCalls)).toBe(0);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
});

test('PRODUCT-004: a newer native gate during session flush prevents the old successful precommit from clearing buffers', async ({ page }) => {
  await open(page); const before = await buffer(page);
  await page.evaluate(() => { window.productTest.holdSession(true); window.productTest.nativeClose('old-session-gate'); });
  await expect.poll(() => page.evaluate(() => window.productTest.counts().controllerFlushCalls)).toBe(1);
  await page.evaluate(() => { window.productTest.nativeClose('new-session-gate'); window.productTest.holdSession(false); });
  await expect(page.getByRole('button', { name: '取消退出', exact: true })).toBeVisible();
  // Drain the old successful writer and LeaveCoordinator continuation before inspecting the buffer.
  await page.evaluate(() => window.productTest.app().flush());
  expect(await buffer(page)).toEqual(before);
  expect(await page.evaluate(() => window.productTest.counts().baselineReleaseCalls)).toBe(0);
  expect(await page.evaluate(() => window.productTest.counts().readerClearCalls)).toBe(0);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([]);
  expect(await page.evaluate(() => window.productTest.closeGate()!.pending)).toBe('new-session-gate');
  await page.getByRole('button', { name: '取消退出', exact: true }).click(); await expect(page.locator('.exit-panel')).toBeHidden();
  expect(await buffer(page)).toEqual(before);
});

test('PRODUCT-004: a human dirty decision stays open beyond the IPC deadline before queued close preparation starts', async ({ page }) => {
  await open(page); await append(page, ' KEEP'); const before = await buffer(page);
  await open(page, ['other']); await append(page, ' DECIDE');
  await page.evaluate(() => { void window.productTest.app().close('other'); });
  const modal = page.locator('dialog[open]'); await expect(modal).toContainText('other.md');
  const dialogId = await modal.getAttribute('aria-labelledby'); await page.clock.install();
  await page.evaluate(() => window.productTest.nativeClose('human-decision'));
  await page.clock.runFor(60000);
  await expect(modal).toHaveAttribute('aria-labelledby', dialogId!); await expect(modal).toContainText('other.md');
  await expect(page.locator('.exit-panel')).toBeHidden();
  expect(await page.evaluate(() => window.productTest.app().editing!.dialogs.pending)).toBe(true);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([]);
  await modal.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(modal).toContainText('md.md'); await page.clock.runFor(60000);
  await expect(modal).toContainText('md.md'); await expect(page.locator('.exit-panel')).toBeHidden();
  await modal.getByRole('button', { name: '取消', exact: true }).click();
  await expect(source(page)).toContainText('KEEP'); expect(await buffer(page)).toEqual(before);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
});

for (const boundary of ['reader-clear', 'resource-close'] as const) test(`PRODUCT-004: queued remove can create a later ${boundary} and cancellation must join it before rebuilding`, async ({ page }) => {
  await open(page); await append(page, ' KEEP'); const retained = await buffer(page);
  await open(page, ['other']); await append(page, ' REMOVE');
  await page.evaluate(boundary => { if (boundary === 'reader-clear') window.productTest.holdReaderClear(true); else window.productTest.holdResourceClose(true); void window.productTest.app().close('other'); }, boundary);
  await expect(page.locator('dialog[open]')).toContainText('other.md'); await page.clock.install();
  await page.evaluate(() => window.productTest.nativeClose('late-remove-clear'));
  await page.locator('dialog[open]').getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.counts().readerClearCalls)).toBe(1);
  await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '取消退出', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '取消退出', exact: true }).click(); await page.clock.runFor(6100);
  await expect(page.getByRole('button', { name: '重试恢复', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  expect(await page.evaluate(() => window.productTest.app().editing!.workspace.editor.documentId)).toBeUndefined();
  expect(await page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('md');
  expect(await buffer(page)).toEqual(retained);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
  await page.evaluate(boundary => { if (boundary === 'reader-clear') window.productTest.holdReaderClear(false); else window.productTest.holdResourceClose(false); }, boundary);
  await expect.poll(() => page.evaluate(() => window.productTest.counts().released)).toContain('other');
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.mutationsFrozen)).toBe(true);
  await page.getByRole('button', { name: '重试恢复', exact: true }).click();
  await expect(page.locator('.exit-panel')).toBeHidden(); await expect(source(page)).toContainText('KEEP');
  expect(await buffer(page)).toEqual(retained);
  await page.evaluate(() => { (window as unknown as { restoredEditor: Element | null }).restoredEditor = document.querySelector('.rw-source .cm-editor'); });
  await append(page, ' CURRENT'); const current = await buffer(page); await page.clock.runFor(10000);
  expect(await buffer(page)).toEqual(current);
  expect(await page.evaluate(() => (window as unknown as { restoredEditor: Element | null }).restoredEditor === document.querySelector('.rw-source .cm-editor'))).toBe(true);
  await expect(source(page)).toBeFocused();
  expect(await page.evaluate(() => window.productTest.closeGate()!.allowed)).toBe(false);
  expect(await page.evaluate(() => window.productTest.counts().finish)).toEqual([false]);
});
