import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

const button = (page: Page, name: string) => page.locator('.rw-toolbar').getByRole('button', { name, exact: true });
const choice = (page: Page, name: string) => page.locator('.rw-choices').getByRole('menuitem', { name, exact: true });
async function open(page: Page, id: string) {
  await page.evaluate(id => window.productTest.open([id]), id);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
}
async function expectMenuCorners(page: Page) {
  const menu = page.getByRole('menu');
  await expect(menu).toHaveCSS('border-radius', '15px');
  const corners = await menu.evaluate(panel => {
    const rect = panel.getBoundingClientRect();
    const items = panel.querySelectorAll('[role=menuitem]');
    return [items[0], items[items.length - 1]].map((item, index) => {
      const box = item.getBoundingClientRect();
      const radius = parseFloat(getComputedStyle(item).borderRadius);
      return { radius, x: box.left - rect.left + radius, y: (index ? rect.bottom - box.bottom : box.top - rect.top) + radius };
    });
  });
  for (const corner of corners) expect(corner).toEqual({ radius: 9, x: 15, y: 15 });
}
async function expectChoiceIcons(page: Page, count: number) {
  const items = page.locator('.rw-choices [role=menuitem]');
  await expect(items).toHaveCount(count);
  const icons = items.locator('svg[aria-hidden=true]');
  await expect(icons).toHaveCount(count);
  for (const icon of await icons.all()) {
    await expect(icon).toBeVisible();
    await expect(icon).toHaveCSS('width', '16px');
    await expect(icon).toHaveCSS('height', '16px');
  }
  expect(new Set(await icons.evaluateAll(nodes => nodes.map(node => node.innerHTML))).size).toBe(count);
}
test.beforeEach(async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?macos-titlebar');
  await page.waitForFunction(() => !!window.productTest);
});

test('Wrap lines keeps its blue icon on hover and at the minimum editor width', async ({ page }) => {
  await open(page, 'md');
  await button(page, '双栏').click();
  const wrap = button(page, '自动换行');
  const idle = await wrap.locator('svg').evaluate(icon => getComputedStyle(icon).color);
  await wrap.hover();
  await expect(wrap).toHaveCSS('border-radius', '8px');
  await expect(wrap.locator('svg')).toHaveCSS('color', idle);
  await wrap.click();
  await expect(wrap).toHaveAttribute('aria-pressed', 'true');
  await expect(wrap.locator('svg')).toHaveCSS('color', 'rgb(23, 106, 196)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(wrap.locator('svg')).toHaveCSS('color', 'rgb(120, 186, 255)');
  await page.setViewportSize({ width: 800, height: 560 });
  await page.locator('.sidebar-toggle').click();
  await page.locator('.sidebar-separator').press('End');
  await expect(page.locator('.rw-toolbar')).toHaveCSS('width', '550px');
  await wrap.hover();
  await expect(wrap.locator('svg')).toHaveCSS('color', 'rgb(120, 186, 255)');
  await wrap.click();
  await expect(wrap).toHaveAttribute('aria-pressed', 'false');
  await expect(wrap.locator('svg')).toHaveCSS('color', 'rgb(173, 173, 178)');
});

test('compact find bars stay below the tools and keep controls in reach in narrow windows', async ({ page }) => {
  await open(page, 'md');
  const bar = page.locator('.qf-find-bar:visible');
  const query = bar.getByRole('searchbox');
  await button(page, '预览').click();
  for (const mode of ['preview', 'source', 'split']) {
    if (mode === 'source') await button(page, '源文').click();
    if (mode === 'split') await button(page, '双栏').click();
    await button(page, '查找').click();
    await expect(query).toBeFocused();
    await expect(query).toHaveCSS('box-shadow', 'none');
    const toggle = bar.locator('button[aria-expanded]');
    if (mode === 'preview') {
      await expect(toggle).toHaveCount(0);
      await expect(bar.locator('.qf-find-row > :first-child')).toHaveRole('searchbox');
      await expect(bar.locator('output')).toBeEmpty();
      await query.fill('Original');
    } else {
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(toggle.locator('svg')).toBeVisible();
      expect((await toggle.boundingBox())!.x).toBeLessThan((await query.boundingBox())!.x);
      await expect(query).toHaveValue('Original');
    }
    await expect(bar.locator('output')).toHaveText(mode === 'preview' ? '1 / 1' : '0 / 1');
    const tools = (await page.locator('.rw-toolbar').boundingBox())!;
    expect((await bar.boundingBox())!.y).toBeGreaterThanOrEqual(tools.y + tools.height - 1);
    await page.setViewportSize({ width: 320, height: 640 });
    await expect.poll(() => bar.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && node.scrollWidth <= node.clientWidth;
    })).toBe(true);
    await expect(bar.getByRole('button', { name: '关闭查找' })).toBeInViewport();
    await expect(bar.locator('output')).toHaveAttribute('aria-live', 'polite');
    await query.press('Escape');
    await page.setViewportSize({ width: 980, height: 640 });
  }
});

test('preview Find resumes the same match and the Replace menu command carries the query into source', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('md', '# ABC\n\nabc and abc.'));
  await open(page, 'md');
  const preview = page.locator('.qf-preview-find');
  const query = preview.getByRole('searchbox');
  const count = preview.locator('output');
  await button(page, '查找').click();
  await query.fill('abc');
  await preview.getByRole('button', { name: '区分大小写' }).click();
  await expect(count).toHaveText('1 / 2');
  await query.press('Enter');
  await expect(count).toHaveText('2 / 2');
  await preview.getByRole('button', { name: '关闭查找' }).click();
  await expect(preview).toBeHidden();
  await page.evaluate(() => window.productTest.command('find'));
  await expect(query).toHaveValue('abc');
  await expect(count).toHaveText('2 / 2');
  await button(page, '复制').click();
  await expect(preview).toBeHidden();
  await expect(page.locator('.rw-choices')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(preview).toBeHidden();
  await button(page, '查找').click();
  await expect(count).toHaveText('2 / 2');
  await expect(preview.locator('button[aria-expanded]')).toHaveCount(0);
  await page.evaluate(() => window.productTest.command('replace'));
  await expect(preview).toBeHidden();
  const source = page.locator('.rw-search');
  await expect(source.getByRole('searchbox')).toHaveValue('abc');
  await expect(source.getByRole('searchbox')).toBeFocused();
  await expect(source.getByRole('textbox')).toBeVisible();
  await expect(source.locator('output')).toHaveText('0 / 2');
  await expect(source.locator('button[aria-expanded=true]')).toBeVisible();
  await expect(page.locator('.cm-content')).toHaveText(/abc and abc/);
});

test('PDF and read-only previews only offer Find; clicking the page dismisses it', async ({ page }) => {
  for (const id of ['md', 'pdf']) {
    await open(page, id);
    if (id === 'md') await page.evaluate(() => window.productTest.app().editing!.session.buffers.setWritable('md', false));
    await button(page, '查找').click();
    const bar = page.locator('.qf-preview-find');
    await expect(bar.getByRole('searchbox')).toBeFocused();
    await expect(bar.locator('button[aria-expanded]')).toHaveCount(0);
    await page.locator('.rw-preview').click({ position: { x: 20, y: 200 } });
    await expect(bar).toBeHidden();
  }
});

test('clicking inside the HTML document dismisses preview Find without losing the query', async ({ page }) => {
  await open(page, 'html');
  const bar = page.locator('.qf-preview-find');
  const query = bar.getByRole('searchbox');
  await button(page, '查找').click();
  await query.fill('Original');
  await expect(bar.locator('button[aria-expanded]')).toHaveCount(0);
  await expect(bar.locator('output')).toHaveText('1 / 1');
  await page.frameLocator('iframe.html-reader').locator('h1').click();
  await expect(bar).toBeHidden();
  await button(page, '查找').click();
  await expect(query).toHaveValue('Original');
  await expect(bar.locator('output')).toHaveText('1 / 1');
});

test('preview and source search share theme colors and Insert uses the primary button palette', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page, 'md');
  await page.evaluate(() => window.productTest.command('find'));
  const panelColors = (selector: string) => page.locator(selector).evaluate(node =>
    [node, node.querySelector('input[type=search]')!, node.querySelector('output')!].map(element => {
      const style = getComputedStyle(element);
      return [style.backgroundColor, style.color, style.borderTopColor];
    }));
  const preview = await panelColors('.qf-preview-find');
  await page.keyboard.press('Escape');
  await button(page, '源文').click();
  await page.evaluate(() => window.productTest.command('find'));
  expect(await panelColors('.rw-search')).toEqual(preview);
  await page.keyboard.press('Escape');
  await button(page, '插入').click();
  await page.locator('.rw-choices').getByRole('menuitem', { name: /表格/ }).click();
  const submit = page.locator('.rw-insert-form button[type=submit]');
  await expect(submit).toBeVisible();
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    const surface = await page.locator('.rw-workspace').evaluate(node => getComputedStyle(node).backgroundColor);
    await expect(submit).toHaveCSS('color', surface);
    await expect(submit).not.toHaveCSS('background-color', surface);
  }
});

test('Markdown buttons and menus edit the selection and share undo history', async ({ page }) => {
  await open(page, 'md');
  await button(page, '双栏').click();
  const source = () => page.evaluate(() => window.productTest.buffer('md').text);
  const select = () => page.evaluate(() => {
    const { view } = window.productTest.app().editing!.workspace.editor;
    view.focus(); view.dispatch({ selection: { anchor: 2, head: 7 } });
  });
  for (const [name, prefix] of [['加粗', '# **Alpha**'], ['斜体', '# *Alpha*']]) {
    await select();
    await button(page, name).click();
    await expect.poll(source).toContain(prefix);
    await expect(page.locator('.cm-content')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(source).toContain('# Alpha');
  }
  await select();
  await button(page, '标题级别').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect.poll(source).toContain('###### Alpha');
  await button(page, '撤销').click();
  await button(page, '列表').click();
  await choice(page, '任务列表').click();
  await expect.poll(source).toContain('- [ ]');
  await button(page, '撤销').click();
  await select();
  await button(page, '插入').click();
  await expect(choice(page, 'Mermaid 图表')).toBeEnabled();
  await choice(page, '行内公式').click();
  await expect.poll(source).toContain('$Alpha$');
});

test('Markdown split view starts synchronized and only the View menu toggles scrolling', async ({ page }) => {
  await open(page, 'md');
  await button(page, '双栏').click();
  const view = () => page.evaluate(() => window.productTest.app().editing!.workspace.captureView());
  await expect(page.locator('button[data-label="同步滚动"]')).toHaveCount(0);
  expect(await view()).toMatchObject({ syncEnabled: true });
  await page.evaluate(() => window.productTest.command('view-sync'));
  expect(await view()).toMatchObject({ syncEnabled: false });
  await page.evaluate(() => window.productTest.command('view-sync'));
  expect(await view()).toMatchObject({ syncEnabled: true });
});

test('editor dropdowns match Copy and only the heading picker uses a check instead of icons', async ({ page }) => {
  await open(page, 'md');
  const geometry = (name: string) => button(page, name).evaluate(node => {
    const icon = node.querySelector('svg')!.getBoundingClientRect();
    const arrow = getComputedStyle(node, '::after');
    return [node.clientWidth, icon.width, icon.left - node.getBoundingClientRect().left, arrow.width, arrow.insetInlineEnd];
  });
  const copy = await geometry('复制');
  await button(page, '源文').click();
  for (const name of ['标题级别', '列表', '插入']) expect(await geometry(name)).toEqual(copy);
  await button(page, '标题级别').click();
  await expect(page.locator('.rw-choices [aria-current=true]')).toBeFocused();
  await expectMenuCorners(page);
  await expect(page.locator('.rw-choices svg')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await button(page, '列表').click();
  await expectChoiceIcons(page, 3);
  await page.keyboard.press('Escape');

  await button(page, '插入').click();
  await expectChoiceIcons(page, 8);
  await page.keyboard.press('Escape');
  await expect(button(page, '插入')).toBeFocused();

  await open(page, 'html');
  await button(page, '源文').click();
  expect(await geometry('插入')).toEqual(copy);
  await button(page, '插入').click();
  await expectChoiceIcons(page, 3);
});

test('Markdown copy menu stays at the end of the editor tools even with the widest sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 560 });
  await open(page, 'md');
  await page.locator('.sidebar-toggle').click();
  await page.locator('.sidebar-separator').press('End');
  await expect(page.locator('.sidebar')).toHaveCSS('width', '420px');
  const copy = button(page, '复制');
  await expect(page.locator('.rw-secondary').getByRole('button', { name: '复制', exact: true })).toHaveCount(1);
  await expect(page.locator('.rw-toolbar-end').getByRole('button', { name: '复制', exact: true })).toHaveCount(0);
  await expect(copy).toHaveCSS('width', '36px');
  await expect(copy.locator('svg')).toHaveCSS('width', '16px');
  await copy.click();
  await expectChoiceIcons(page, 4);
  await expectMenuCorners(page);
  const { x, y } = (await copy.boundingBox())!;
  await page.screenshot({ path: test.info().outputPath('copy-menu.png'), clip: { x: x - 180, y: y - 8, width: 280, height: 208 } });
  await page.keyboard.press('Escape');
  await expect(copy).toBeFocused();

  await button(page, '源文').click();
  await expect(copy).toBeInViewport({ ratio: 1 });
  await expect(copy).toHaveCSS('width', '36px');
  await copy.click();
  await expect(choice(page, '复制 Markdown 原文')).toBeFocused();
  await expectChoiceIcons(page, 4);
  await page.keyboard.press('Escape');
  await expect(copy).toBeFocused();
});

test('all Markdown modes copy the current source, plain text or semantic rich text without editor chrome', async ({ page }) => {
  const source = '# Title\n\n**Bold** body\n';
  await page.evaluate(text => {
    window.productTest.update('md', text);
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text: string) { document.body.dataset.plain = text; },
      async write([item]: ClipboardItem[]) {
        document.body.dataset.plain = await (await item.getType('text/plain')).text();
        document.body.dataset.rich = await (await item.getType('text/html')).text();
      },
    } });
  }, source);
  await open(page, 'md');
  await expect(page.locator('.qf-md-preview-content')).toContainText('Bold body');
  const copy = async (name: string) => {
    await button(page, '复制').click();
    await choice(page, name).click();
  };
  const body = page.locator('body');
  for (const [mode, word] of [['预览', 'Bold'], ['双栏', 'Split'], ['源文', 'Source']]) {
    const draft = source.replace('Bold', word);
    if (mode !== '预览') {
      await button(page, mode).click();
      await page.locator('.cm-content').press('ControlOrMeta+a');
      await page.keyboard.insertText(draft);
    }
    await copy('复制 Markdown 原文');
    await expect(body).toHaveAttribute('data-plain', draft);
    await expect(page.locator('.qf-md-preview-content strong')).toHaveText(word);
    await copy('复制纯文本');
    await expect(body).toHaveAttribute('data-plain', new RegExp(`^Title\\s+${word} body\\s*$`));
    await copy('复制富文本');
    await expect(body).toHaveAttribute('data-rich', new RegExp(`<strong>${word}</strong>`));
    expect(await body.getAttribute('data-rich')).not.toMatch(/class=|data-|<button|style=/);
    expect(await page.evaluate(() => window.productTest.app().editing!.workspace.editor.mounted)).toBe(mode !== '预览');
  }
});

async function captureCopy(page: Page) {
  await page.evaluate(() => {
    document.body.dataset.copied = 'previous clipboard';
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text: string) { document.body.dataset.copied = text; },
      async write([item]: ClipboardItem[]) {
        if (item.types.join() !== 'text/plain') throw new Error('Unexpected clipboard format');
        document.body.dataset.copied = await (await item.getType('text/plain')).text();
      },
    } });
  });
}

test('Copy File uses the current registration across all five document kinds without saving drafts', async ({ page }) => {
  await captureCopy(page);
  const expected = [];
  for (const id of ['html', 'pdf', 'md', 'plain', 'code']) {
    await open(page, id);
    const editor = id === 'plain' || id === 'code';
    if (editor) {
      await page.locator('.cm-content').press('ControlOrMeta+a');
      await page.keyboard.insertText('Unsaved ' + id);
      await button(page, '复制').click();
      await choice(page, '复制纯文本').click();
      await expect(page.locator('body')).toHaveAttribute('data-copied', 'Unsaved ' + id);
    }
    const previous = await page.locator('body').getAttribute('data-copied');
    await button(page, '复制').click();
    await expectChoiceIcons(page, id === 'md' ? 4 : 2);
    await choice(page, '复制文件').click();
    expected.push({ documentId: id, registrationId: `reg-${id}-0` });
    await expect.poll(() => page.evaluate(() => window.productTest.counts().copiedFiles)).toEqual(expected);
    await expect(page.locator('body')).toHaveAttribute('data-copied', previous!);
    if (editor) expect(await page.evaluate(id => window.productTest.buffer(id).dirty, id)).toBe(true);
  }
  await page.evaluate(() => window.productTest.repeat('code'));
  const current = await page.evaluate(() => window.productTest.snapshot().documents.find(doc => doc.id === 'code')!.registrationId);
  expect(current).not.toBe('reg-code-0');
  await button(page, '复制').click();
  await choice(page, '复制文件').click();
  await expect.poll(() => page.evaluate(() => window.productTest.counts().copiedFiles.at(-1))).toEqual({ documentId: 'code', registrationId: current });
  expect(await page.evaluate(() => window.productTest.counts().commits)).toBe(0);
});

test('HTML copies rendered paragraphs without markup or hidden content in every view', async ({ page }) => {
  await captureCopy(page);
  await page.evaluate(() => window.productTest.update('html',
    '<style>.secret {display:none}</style><h1>标题</h1><p>First &amp; <b>second</b></p><p class="secret">Hidden</p>'));
  await open(page, 'html');
  const preview = page.frameLocator('iframe.html-reader');
  await expect(preview.locator('h1')).toHaveText('标题');
  for (const name of ['预览', '双栏', '源文']) {
    await button(page, name).click();
    await page.evaluate(() => { document.body.dataset.copied = ''; });
    await button(page, '复制').click();
    await choice(page, '复制纯文本').click();
    await expect(page.locator('body')).toHaveAttribute('data-copied', /^标题\n+First & second\s*$/);
  }
});

test('a pending HTML copy is cancelled when switching documents', async ({ page }) => {
  await captureCopy(page);
  // Install before the bridge so the response stays pending until disposal.
  await page.addInitScript(() => {
    window.addEventListener('message', event => {
      if (event.data?.type !== 'READ_TEXT') return;
      event.stopImmediatePropagation();
      document.body.dataset.pending = 'true';
    });
  });
  await open(page, 'html');
  const body = page.frameLocator('iframe.html-reader').locator('body');
  await button(page, '复制').click();
  await choice(page, '复制纯文本').click();
  await expect(body).toHaveAttribute('data-pending', 'true');
  await open(page, 'other');
  await expect(page.locator('.rw-feedback')).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-copied', 'previous clipboard');
});

test('PDF copies text from every page in reading order and stays on the current page', async ({ page }) => {
  await captureCopy(page);
  await page.evaluate(() => window.productTest.samplePdf(12));
  await open(page, 'pdf');
  await expect(page.locator('.rw-page-button')).toHaveText('1 / 12');
  await expect(page.locator('.qf-pdf-page[data-page="12"] canvas')).toHaveCount(0);
  await button(page, '复制').click();
  await choice(page, '复制纯文本').click();
  const text = Array.from({ length: 12 }, (_, i) => `QuickFile PDF page ${i + 1}\nSelectable offline text ${i + 1}`).join('\n\n');
  await expect(page.locator('body')).toHaveAttribute('data-copied', text);
  await expect(page.locator('.rw-page-button')).toHaveText('1 / 12');
  await expect(page.locator('.qf-pdf-page[data-page="12"] canvas')).toHaveCount(0);
});

test('a scanned PDF leaves previous clipboard text intact and still offers Copy File', async ({ page }) => {
  await captureCopy(page);
  await page.evaluate(() => window.productTest.samplePdf(1, true));
  await open(page, 'pdf');
  await expect(page.locator('.rw-page-button')).toHaveText('1 / 1');
  await button(page, '复制').click();
  await choice(page, '复制纯文本').click();
  await expect(page.locator('.rw-feedback')).toHaveText('预览中没有可复制的文字。');
  await expect(page.locator('body')).toHaveAttribute('data-copied', 'previous clipboard');
  await button(page, '复制').click();
  await choice(page, '复制文件').click();
  await expect(page.locator('.rw-feedback')).toHaveText('已复制');
});

test('HTML refresh renders the unsaved buffer without reloading the file', async ({ page }) => {
  await open(page, 'html');
  expect(await page.locator('.rw-modes button').evaluateAll(items => items.map(node => node.ariaLabel))).toEqual(['源文', '双栏', '预览']);
  await button(page, '源文').click();
  await expect(button(page, '刷新预览')).toHaveCount(0);
  const draft = '<h1>Unsaved draft</h1>';
  await page.locator('.cm-content').press('ControlOrMeta+a');
  await page.keyboard.insertText(draft);
  await button(page, '预览').click();
  const preview = page.locator('.rw-preview-root > :not([inert]) iframe.html-reader');
  await expect(preview.contentFrame().getByRole('heading')).toHaveText('Unsaved draft');
  const previous = await preview.elementHandle();
  await button(page, '刷新预览').click();
  await expect.poll(() => previous!.evaluate(frame => frame.isConnected)).toBe(false);
  await expect(preview.contentFrame().getByRole('heading')).toHaveText('Unsaved draft');
  expect(await page.evaluate(() => window.productTest.buffer('html'))).toMatchObject({ dirty: true, text: draft });
});

test('PDF has separate fit controls, a zoom picker, and restores the selected fit per document', async ({ page }) => {
  await open(page, 'pdf');
  const width = button(page, '适合宽度'), whole = button(page, '适合整页'), zoom = button(page, 'PDF 缩放');
  await expect(width).toHaveAttribute('aria-pressed', 'true');
  await whole.click();
  await expect(whole).toHaveAttribute('aria-pressed', 'true');
  await expect(width).toHaveAttribute('aria-pressed', 'false');
  await button(page, '下一页').click();
  await expect(page.locator('.rw-page-button')).toHaveText('2 / 3');
  await open(page, 'md');
  await page.evaluate(() => window.productTest.app().activate('pdf'));
  await expect(whole).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.rw-page-button')).toHaveText('2 / 3');
  await zoom.click();
  await expectMenuCorners(page);
  await choice(page, '200%').click();
  await expect(zoom).toHaveText('200%');
  await expect(button(page, '放大')).toBeDisabled();
  await expect(whole).toHaveAttribute('aria-pressed', 'false');
  await button(page, '缩小').click();
  await expect(zoom).toHaveText('175%');
  await width.click();
  await expect(width).toHaveAttribute('aria-pressed', 'true');
});
