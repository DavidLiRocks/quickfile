import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => { await page.goto('/tests/workspace/fixture.html'); await page.waitForFunction(() => window.workspaceReady); });
async function clickTool(page: Page, label: string) {
  if (label === '包裹 HTML 标签') {
    await clickTool(page, '插入');
    await page.getByRole('menuitem', { name: label, exact: true }).click();
    return;
  }
  if (label === '源文替换') {
    await clickTool(page, '查找');
    await page.locator('.rw-search button[aria-expanded=false]').click();
    return;
  }
  await page.locator('.rw-toolbar').getByRole('button', { name: label, exact: true }).click();
}
const ratio = (page: Page) => page.evaluate(() => (window.workspaceTest.workspace.captureView() as { splitRatio: number }).splitRatio);

async function selectTitle(page: Page) {
  await page.evaluate(() => {
    const { view } = window.workspaceTest.workspace.editor;
    view.focus(); view.dispatch({ selection: { anchor: 2, head: 9 } });
  });
  await expect(page.locator('.cm-content')).toBeFocused();
}
const sourceText = (page: Page) => page.evaluate(() => window.workspaceTest.buffers.get('md').state.doc.toString());

test('editor menu: native commands, shortcuts and undo use the same selection', async ({ page }) => {
  await selectTitle(page);
  await page.evaluate(() => window.workspaceTest.workspace.menuCommand({ command: 'heading-3', operationId: 'heading' }));
  expect(await sourceText(page)).toMatch(/^### Heading/);
  await page.keyboard.press('ControlOrMeta+b');
  await page.evaluate(() => window.workspaceTest.workspace.menuCommand({ command: 'bold', operationId: 'echo' }));
  expect(await sourceText(page)).toMatch(/^### \*\*Heading\*\*/);
  await page.keyboard.press('ControlOrMeta+i');
  expect(await sourceText(page)).toMatch(/^### \*\*\*Heading\*\*\*/);
  const body = await page.evaluate(() => navigator.platform.startsWith('Mac')) ? 'Meta+Alt+0' : 'Control+0';
  await page.keyboard.press(body);
  expect(await sourceText(page)).toMatch(/^\*\*\*Heading\*\*\*/);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await sourceText(page)).toMatch(/^### \*\*\*Heading\*\*\*/);
  await page.keyboard.press(body);
  expect(await sourceText(page)).toMatch(/^\*\*\*Heading\*\*\*/);
});

test('editor menu: Alt+Shift+F formats source once, without taking over Find or list search', async ({ page }) => {
  const original = await page.evaluate(() => {
    const h = window.workspaceTest;
    h.set('code');
    h.workspace.editor.view.focus();
    return h.buffers.get('code').state.doc.toString();
  });
  const format = page.getByRole('button', { name: '格式化源文', exact: true });
  await expect(format).toHaveAttribute('aria-keyshortcuts', 'Alt+Shift+F');
  await expect(format).toHaveAttribute('title', /⌥⇧F|Alt\+Shift\+F/);
  await page.keyboard.press('Alt+Shift+f');
  const state = () => page.evaluate(() => {
    const buffer = window.workspaceTest.buffers.get('code');
    return { text: buffer.state.doc.toString(), revision: buffer.revision };
  });
  await expect.poll(state).toEqual({ text: '{\n  "b": 2,\n  "a": 1\n}\n', revision: 1 });
  await page.evaluate(() => window.workspaceTest.workspace.menuCommand({ command: 'format-source', operationId: 'echo' }));
  await page.keyboard.press('ControlOrMeta+z');
  expect(await state()).toEqual({ text: original, revision: 2 });
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.getByRole('searchbox', { name: '源文查找' })).toBeFocused();
});

test('editor menu: Option-produced characters, IME, auto-repeat and busy formatting', async ({ page }) => {
  await selectTitle(page);
  const results = await page.evaluate(() => {
    const h = window.workspaceTest;
    const press = (extra: KeyboardEventInit = {}) => h.workspace.editor.view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Ï', code: 'KeyF', altKey: true, shiftKey: true, ...extra }),
    );
    const markdown = press();
    h.set('code'); h.workspace.editor.view.focus(); h.delayed(true);
    const composing = press({ isComposing: true });
    const listSearch = press({ key: 'k', code: 'KeyK', metaKey: true, altKey: false, shiftKey: false });
    const extraModifier = press({ ctrlKey: true });
    const repeat = press({ repeat: true });
    const idle = !h.workspace.isFormatting('code');
    const format = press();
    const busy = h.workspace.isFormatting('code');
    const held = press({ repeat: true });
    h.finishFormat();
    return { markdown, composing, listSearch, extraModifier, repeat, idle, format, busy, held };
  });
  // dispatchEvent returns false when the editor consumes the keystroke.
  expect(results).toEqual({ markdown: true, composing: true, listSearch: true, extraModifier: true,
    repeat: false, idle: true, format: false, busy: true, held: false });
});

test('editor menu: insert forms retain selected text and do not edit another document', async ({ page }) => {
  await selectTitle(page);
  const mac = await page.evaluate(() => navigator.platform.startsWith('Mac'));
  await page.keyboard.press(mac ? 'Meta+Alt+k' : 'Control+k');
  const popup = page.locator('.rw-popover[role=dialog]');
  await expect(popup.locator('input').nth(1)).toHaveValue('Heading');
  await popup.locator('input').first().fill('https://example.com/test');
  await popup.getByRole('button', { name: '插入', exact: true }).click();
  expect(await sourceText(page)).toMatch(/^# \[Heading\]\(https:\/\/example.com\/test\)/);
  await expect(page.locator('.cm-content')).toBeFocused();
  await page.evaluate(() => window.workspaceTest.workspace.menuCommand({ command: 'table', operationId: 'table' }));
  await popup.getByRole('spinbutton', { name: '行数' }).fill('2');
  await popup.getByRole('spinbutton', { name: '列数' }).fill('2');
  await popup.getByRole('button', { name: '插入', exact: true }).click();
  expect(await sourceText(page)).toContain('|  |  |\n| --- | --- |\n|  |  |');
  await page.keyboard.press('ControlOrMeta+Shift+i');
  await expect(popup.locator('input').first()).toBeVisible();
  await page.evaluate(() => window.workspaceTest.set('other'));
  await expect(popup).toBeHidden();
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('other').dirty)).toBe(false);
});

test('editor menu: an empty style can be cancelled before typing', async ({ page }) => {
  await selectTitle(page);
  const before = await sourceText(page);
  await page.evaluate(() => {
    const { view } = window.workspaceTest.workspace.editor;
    view.dispatch({ selection: { anchor: view.state.doc.length } });
  });
  await page.keyboard.press('ControlOrMeta+b');
  expect(await sourceText(page)).toBe(before + '****');
  await page.keyboard.press('ControlOrMeta+b');
  expect(await sourceText(page)).toBe(before);
  await page.keyboard.press('ControlOrMeta+Shift+x');
  await page.keyboard.press('ControlOrMeta+Shift+x');
  expect(await sourceText(page)).toBe(before);
});

test('editor menu: rejects preview, sidebar, composition, and non-Markdown targets', async ({ page }) => {
  await selectTitle(page);
  const dirty = await page.evaluate(() => {
    const { workspace, set, buffers } = window.workspaceTest;
    const send = () => workspace.menuCommand({ command: 'bold', operationId: crypto.randomUUID() });
    buffers.beginComposition('md'); send(); buffers.endComposition('md');
    document.querySelector<HTMLButtonElement>('#sidebar')!.focus(); send();
    set('md', { mode: 'preview' }); send();
    for (const id of ['ro', 'html', 'code']) { set(id, { mode: 'source' }); workspace.editor.view.focus(); send(); }
    set('pdf'); send();
    return buffers.listDirty().length;
  });
  expect(dirty).toBe(0);
});

test('one toolbar, one EditorView, one pixel layout and six pixel target', async ({ page }) => {
  const geometry = await page.evaluate(() => {
    const separator = document.querySelector<HTMLElement>('.rw-separator')!, body = document.querySelector<HTMLElement>('.rw-body')!;
    return { separator: separator.getBoundingClientRect().width, hit: getComputedStyle(separator, '::before').width,
      source: document.querySelector('.rw-source')!.getBoundingClientRect().width, preview: document.querySelector('.rw-preview')!.getBoundingClientRect().width,
      body: body.clientWidth, toolbar: document.querySelector('.rw-toolbar')!.getBoundingClientRect().height };
  });
  expect(geometry.separator).toBe(1); expect(geometry.hit).toBe('6px'); expect(geometry.toolbar).toBe(40);
  expect(geometry.source + geometry.preview + 1).toBeCloseTo(geometry.body, 0);
  await expect(page.locator('.cm-editor')).toHaveCount(1); await expect(page.locator('.rw-toolbar')).toHaveCount(1);
  await expect(page.locator('.rw-preview-root iframe')).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath(`${test.info().project.name}-workspace.png`) });
});

test('synchronous switching preserves drafts, selection, baseline, same view and sidebar focus', async ({ page }) => {
  const state = await page.evaluate(() => {
    const h = window.workspaceTest, host = h.workspace.editor, original = host.view;
    host.view.dispatch({ selection: { anchor: 3, head: 8 } }); host.execute({ type: 'insert', text: 'draft' });
    const saved = h.buffers.get('md').state.selection.toJSON(), revision = h.buffers.get('md').revision, baseline = h.buffers.get('md').baseVersion;
    document.querySelector<HTMLButtonElement>('#sidebar')!.focus();
    const switched = h.set('other'), back = h.set('md');
    return { switched, back, sameView: original === host.view, focus: document.activeElement?.id, saved, actual: host.view.state.selection.toJSON(),
      revision, finalRevision: h.buffers.get('md').revision, baseline, finalBaseline: h.buffers.get('md').baseVersion, dirty: h.buffers.get('md').dirty, count: document.querySelectorAll('.cm-editor').length };
  });
  expect(state.switched.accepted).toBe(true); expect(state.back.accepted).toBe(true); expect(state.sameView).toBe(true); expect(state.focus).toBe('sidebar');
  expect(state.actual).toEqual(state.saved); expect(state.finalRevision).toBe(state.revision); expect(state.finalBaseline).toBe(state.baseline); expect(state.dirty).toBe(true); expect(state.count).toBe(1);
  await page.evaluate(() => window.workspaceTest.set('pdf'));
  await expect(page.locator('.cm-editor')).toHaveCount(0); await expect(page.locator('button[data-label="保存"]')).toBeHidden();
  await expect(page.locator('.rw-modes')).toBeHidden();
  await clickTool(page, '下一页'); expect(await page.evaluate(() => window.workspaceTest.calls)).toContain('pdf:pdf:next-page:');
});

test('composition rejects switch, hide, empty state and disposal until composition completes', async ({ page }) => {
  const result = await page.evaluate(() => {
    const h = window.workspaceTest; h.workspace.editor.view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    return { switch: h.set('other'), empty: h.workspace.setDocument(null), dispose: h.workspace.dispose(), id: h.workspace.editor.documentId, blocked: h.blocked };
  });
  expect(result.switch).toEqual({ accepted: false, reason: 'COMPOSING' }); expect(result.empty.accepted).toBe(false); expect(result.dispose.accepted).toBe(false); expect(result.id).toBe('md');
  await expect(page.getByRole('button', { name: '预览', exact: true })).toBeDisabled();
  await page.evaluate(() => window.workspaceTest.workspace.editor.view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await expect.poll(() => page.evaluate(() => window.workspaceTest.buffers.isComposing('md'))).toBe(false);
  expect(await page.evaluate(() => window.workspaceTest.set('other'))).toEqual({ accepted: true });
});

test('splitter keyboard boundaries, double click and resize preserve preferred ratio', async ({ page }) => {
  const separator = page.getByRole('separator', { name: '调整源文与预览宽度' });
  await separator.focus(); await page.keyboard.press('ArrowRight'); expect(await ratio(page)).toBeCloseTo(.52);
  await page.keyboard.press('Home'); expect(await page.locator('.rw-source').evaluate(node => node.getBoundingClientRect().width)).toBeCloseTo(260, 0);
  await page.keyboard.press('End'); expect(await page.locator('.rw-preview').evaluate(node => node.getBoundingClientRect().width)).toBeCloseTo(260, 0);
  await separator.dblclick(); expect(await page.evaluate(() => window.workspaceTest.settings.get().split)).toEqual({ mode: 'minimum' });
  await page.evaluate(() => {
    window.workspaceTest.settings.setSplit({ mode: 'ratio', sourceRatio: .7 });
    window.workspaceTest.set('md', { splitRatio: .7 });
  });
  await page.setViewportSize({ width: 800, height: 600 }); await expect.poll(() => page.locator('.rw-preview').evaluate(node => Math.round(node.getBoundingClientRect().width))).toBe(260);
  expect(await ratio(page)).toBe(.7); await separator.click(); expect(await ratio(page)).toBe(.7);
  await page.setViewportSize({ width: 1180, height: 800 }); await expect.poll(() => page.locator('.rw-source').evaluate(node => node.getBoundingClientRect().width)).toBeCloseTo(1019 * .7, 0);
  expect(await ratio(page)).toBe(.7);
});

test('pointer capture crosses an opaque iframe and Escape/pointercancel/lostcapture roll back', async ({ page }) => {
  const separator = page.locator('.rw-separator'); let box = (await separator.boundingBox())!;
  await page.mouse.move(box.x + .5, box.y + 150); await page.mouse.down(); await page.mouse.move(box.x + 180, box.y + 180);
  await expect(page.locator('.rw-resize-shield')).toBeVisible(); await page.mouse.up(); expect(await ratio(page)).toBeGreaterThan(.65);
  await expect(page.locator('.rw-resize-shield')).toHaveCount(0); const committed = await ratio(page);
  for (const cancel of ['Escape', 'pointercancel', 'lostpointercapture']) {
    box = (await separator.boundingBox())!; const before = await page.evaluate(() => window.workspaceTest.views.length);
    await separator.evaluate(node => node.addEventListener('pointerdown', event => { (node as HTMLElement).dataset.pointer = String((event as PointerEvent).pointerId); }, { once: true }));
    await page.mouse.move(box.x + .5, box.y + 150); await page.mouse.down(); await page.mouse.move(box.x - 150, box.y + 200);
    if (cancel === 'Escape') await page.keyboard.press('Escape');
    else await separator.evaluate((node, type) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: Number((node as HTMLElement).dataset.pointer) })), cancel);
    await page.mouse.up(); expect(await ratio(page)).toBe(committed); expect(await page.evaluate(() => window.workspaceTest.views.length)).toBe(before);
    await expect(page.locator('.rw-resize-shield')).toHaveCount(0);
  }
});

test('literal source search counts without moving selection and replaces all with one undo', async ({ page }) => {
  const selection = await page.evaluate(() => window.workspaceTest.workspace.editor.view.state.selection.toJSON());
  await page.evaluate(() => window.workspaceTest.workspace.findCurrent('replace'));
  await page.getByRole('searchbox', { name: '源文查找' }).fill('hello');
  await expect(page.locator('.rw-search output')).toHaveText('0 / 3');
  expect(await page.evaluate(() => window.workspaceTest.workspace.editor.view.state.selection.toJSON())).toEqual(selection);
  await page.getByRole('button', { name: '区分大小写', exact: true }).click(); await expect(page.locator('.rw-search output')).toHaveText('0 / 2');
  await page.getByRole('textbox', { name: '替换为', exact: true }).fill('NEW'); await page.getByRole('button', { name: '全部替换', exact: true }).click();
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('md').state.doc.toString())).toContain('NEW HELLO NEW\\n');
  await page.keyboard.press('Escape'); await page.locator('.cm-content').press('ControlOrMeta+z');
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('md').state.doc.toString())).toContain('hello HELLO hello\\n');
  await page.evaluate(() => window.workspaceTest.workspace.findCurrent('replace'));
  await page.getByRole('searchbox', { name: '源文查找' }).fill('\\n'); await expect(page.locator('.rw-search output')).toHaveText('0 / 1');
  await page.evaluate(() => window.workspaceTest.set('other')); await expect(page.locator('.rw-search')).toBeHidden();
});

test('find bar uses the compact shared chrome and left disclosure for replacement', async ({ page }) => {
  await page.evaluate(() => window.workspaceTest.workspace.findCurrent('find'));
  const bar = page.locator('.rw-search');
  const toggle = bar.getByRole('button', { name: '查找和替换…' });
  const input = bar.getByRole('searchbox', { name: '源文查找' });
  const replacement = bar.getByRole('textbox', { name: '替换为' });
  await expect(input).toHaveAttribute('placeholder', '查找');
  await expect(input).toHaveCSS('box-shadow', 'none');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle.locator('svg')).toBeVisible();
  await expect(replacement).toBeHidden();
  await input.fill('hello');
  await expect(bar.locator('output')).toHaveText('0 / 3');
  const start = (await input.boundingBox())!;
  expect((await toggle.boundingBox())!.x).toBeLessThan(start.x);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(replacement).toBeFocused();
  await expect(replacement).toHaveCSS('box-shadow', 'none');
  expect((await replacement.boundingBox())!.x).toBe(start.x);
  expect(await input.boundingBox()).toEqual(start);
  await expect(bar.getByRole('button', { name: '替换', exact: true })).toHaveText('替换');
  await expect(bar.getByRole('button', { name: '全部替换', exact: true })).toHaveText('全部替换');
  await replacement.fill('world');
  await toggle.press('Space');
  await expect(replacement).toBeHidden();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('hello');
  await toggle.click();
  await expect(replacement).toHaveValue('world');
});

test('source Find remembers inputs and match on close, and dismisses before a toolbar action', async ({ page }) => {
  const bar = page.locator('.rw-search');
  const input = bar.getByRole('searchbox');
  const replacement = bar.getByRole('textbox');
  const count = bar.locator('output');
  await clickTool(page, '源文替换');
  await input.fill('hello');
  await replacement.fill('world');
  await input.press('Enter');
  await input.press('Enter');
  await expect(count).toHaveText('2 / 3');
  const selection = () => page.evaluate(() => window.workspaceTest.workspace.editor.view.state.selection.toJSON());
  const second = await selection();
  await input.press('Escape');
  await expect(bar).toBeHidden();
  await expect(page.locator('.rw-search-match')).toHaveCount(0);
  await clickTool(page, '查找');
  await expect(input).toHaveValue('hello');
  await expect(count).toHaveText('2 / 3');
  expect(await selection()).toEqual(second);
  await bar.locator('button[aria-expanded=false]').click();
  await expect(replacement).toHaveValue('world');
  const wrap = page.locator('.rw-toolbar').getByRole('button', { name: '自动换行' });
  const pressed = await wrap.getAttribute('aria-pressed');
  await wrap.click();
  await expect(bar).toBeHidden();
  await expect(wrap).toHaveAttribute('aria-pressed', String(pressed !== 'true'));
  await page.evaluate(() => window.workspaceTest.workspace.findCurrent('replace'));
  await expect(replacement).toHaveValue('world');
  await expect(count).toHaveText('2 / 3');
  await input.press('Enter');
  await expect(count).toHaveText('3 / 3');
  await bar.getByRole('button', { name: '关闭查找' }).click();
  await page.evaluate(() => window.workspaceTest.set('other'));
  await clickTool(page, '源文替换');
  await expect(input).toHaveValue('');
  await expect(replacement).toHaveValue('');
  await expect(count).toBeEmpty();
});

test('preview search forwards to root, replacement changes to source and readonly prevents mutation', async ({ page }) => {
  await page.getByRole('button', { name: '预览', exact: true }).click();
  await page.evaluate(() => window.workspaceTest.workspace.findCurrent('find'));
  expect(await page.evaluate(() => window.workspaceTest.calls)).toContain('find:md'); await expect(page.locator('.rw-search')).toBeHidden();
  await page.evaluate(() => window.workspaceTest.workspace.findCurrent('replace'));
  expect(await page.evaluate(() => (window.workspaceTest.workspace.captureView() as { mode: string }).mode)).toBe('source');
  await page.keyboard.press('Escape'); await page.evaluate(() => window.workspaceTest.set('ro', { mode: 'preview' }));
  await expect(page.locator('.rw-modes')).toBeHidden();
  await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'false');
  await clickTool(page, '查找'); await page.getByRole('searchbox', { name: '源文查找' }).fill('only'); await expect(page.locator('.rw-search output')).toHaveText('0 / 1');
  await expect(page.locator('.rw-search button[aria-expanded]')).toBeDisabled();
});

test('legacy split code views use one editor and format source CAS refuses late output', async ({ page }) => {
  await page.evaluate(() => window.workspaceTest.set('code', { mode: 'split', codePreviewFormatting: true }));
  const original = await page.evaluate(() => window.workspaceTest.buffers.get('code').state.doc.toString());
  await expect(page.locator('.rw-body')).toHaveAttribute('data-mode', 'source');
  await expect(page.locator('.rw-modes')).toBeHidden();
  await expect(page.locator('button[data-label="格式化代码预览"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('code').dirty)).toBe(false);
  await clickTool(page, '格式化源文'); await expect.poll(() => page.evaluate(() => window.workspaceTest.buffers.get('code').dirty)).toBe(true);
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('code').state.doc.toString())).toContain('\n  "b": 2');
  await clickTool(page, '撤销'); expect(await page.evaluate(() => window.workspaceTest.buffers.get('code').state.doc.toString())).toBe(original);
  await page.evaluate(() => window.workspaceTest.delayed(true)); await clickTool(page, '格式化源文');
  await page.evaluate(() => { window.workspaceTest.workspace.editor.execute({ type: 'insert', text: 'USER INPUT' }); window.workspaceTest.finishFormat(); });
  await expect(page.locator('.rw-feedback')).toContainText('内容已变化');
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('code').state.doc.toString())).toContain('USER INPUT');
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('code').state.doc.toString())).not.toContain('STALE FORMAT');
});

for (const stallWorker of [true, false]) {
  test(`format source stops at the deadline with a held helper and a ${stallWorker ? 'stalled' : 'successful'} worker`, async ({ page }) => {
    let release!: () => void;
    let requested = false;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/src/ui/source-format.ts*', async route => {
      requested = true;
      await held;
      await route.continue();
    });
    const original = await page.evaluate(stall => {
      const h = window.workspaceTest;
      h.set('code', { mode: 'source' });
      h.delayed(stall);
      return h.buffers.get('code').state.doc.toString();
    }, stallWorker);
    await page.clock.install();
    const button = page.getByRole('button', { name: '格式化源文', exact: true });
    await button.click();
    await expect.poll(() => requested).toBe(true);
    try {
      await page.clock.fastForward(3100);
      await expect(page.locator('.rw-feedback')).toContainText('TIMEOUT');
      await expect(button).toBeEnabled();
    } finally { release(); }
    const source = () => page.evaluate(() => window.workspaceTest.buffers.get('code').state.doc.toString());
    expect(await source()).toBe(original);
    await page.evaluate(() => { window.workspaceTest.finishFormat(); window.workspaceTest.delayed(false); });
    expect(await source()).toBe(original);
    await button.click();
    await expect.poll(source).toContain('\n  "b": 2');
    await clickTool(page, '撤销');
    expect(await source()).toBe(original);
  });
}

test('workspace preserves its synchronization preference and newest captured reading position', async ({ page }) => {
  await page.evaluate(() => window.workspaceTest.workspace.viewCommand('view-sync'));
  const merged = await page.evaluate(() => {
    const h = window.workspaceTest, old = h.entries.get('md')!.viewState;
    const captured = h.workspace.captureView({ ...old, sourceLine: 15, syncEnabled: true } as typeof old);
    return captured;
  });
  expect(merged).toMatchObject({ syncEnabled: false, sourceLine: 15 });
  await page.evaluate(() => window.workspaceTest.workspace.viewCommand('view-wrap'));
  expect(await page.evaluate(() => window.workspaceTest.views.at(-1)!.view)).toMatchObject({ syncEnabled: false, sourceLine: 15 });
});

test('real formatter worker formats JSON and preserves HTML raw text without a disk action', async ({ page }) => {
  await page.evaluate(() => { window.workspaceTest.realFormatter(); window.workspaceTest.set('code'); });
  await clickTool(page, '格式化源文'); await expect.poll(() => page.evaluate(() => window.workspaceTest.buffers.get('code').dirty)).toBe(true);
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('code').state.doc.toString())).toContain('"b": 2');
  await clickTool(page, '撤销'); expect(await page.evaluate(() => window.workspaceTest.buffers.get('code').state.doc.toString())).toBe('{"b":2,"a":1}');
  await page.evaluate(() => {
    const h = window.workspaceTest; h.set('html', { mode: 'source' });
    h.workspace.editor.execute({ type: 'format', expectedRevision: h.buffers.get('html').revision, text: '<div   class="a"  id="b" >x</div><pre> sensitive   whitespace </pre><script>window.never=true</script>' });
  });
  await clickTool(page, '格式化源文'); await expect.poll(() => page.evaluate(() => window.workspaceTest.buffers.get('html').state.doc.toString())).toContain('<div class="a" id="b">');
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('html').state.doc.toString())).toContain('<pre> sensitive   whitespace </pre><script>window.never=true</script>');
  expect(await page.evaluate(() => (window as unknown as { never?: boolean }).never)).toBeUndefined();
  expect(await page.evaluate(() => window.workspaceTest.calls)).toEqual([]);
});

test('100KiB and 5MiB searches yield, cap results honestly, and cancel old queries', async ({ page }, testInfo) => {
  const measures = [];
  measures.push(await page.evaluate(() => window.workspaceTest.measureSearch(100 * 1024, 'needle', true)));
  measures.push(await page.evaluate(() => window.workspaceTest.measureSearch(5 * 1024 * 1024, 'a')));
  measures.push(await page.evaluate(() => window.workspaceTest.measureSearch(5 * 1024 * 1024, 'z')));
  measures.push(await page.evaluate(() => window.workspaceTest.measureSearch(100 * 1024, 'a'.repeat(63) + 'b')));
  expect(measures[0].limited).toBe(false); expect(measures[1].limited).toBe(true); expect(measures[1].count).toBe(50_000);
  expect(measures[2].count).toBe(0); expect(measures[2].ticks).toBeGreaterThan(2);
  for (const measured of measures) expect(measured.maxSliceMs).toBeLessThan(50);
  await page.evaluate(() => window.workspaceTest.largeDocument(5 * 1024 * 1024)); await clickTool(page, '源文替换');
  const search = page.getByRole('searchbox', { name: '源文查找' });
  await search.fill('a'); await expect(page.locator('.rw-search output')).toContainText('达到检索限额');
  await expect(page.getByRole('button', { name: '全部替换', exact: true })).toBeDisabled();
  await search.fill('z'); await search.fill('a');
  await expect(page.locator('.rw-search output')).toContainText('达到检索限额');
  await search.fill('z'); await page.keyboard.press('Escape');
  await page.evaluate(() => window.workspaceTest.set('other')); await expect(page.locator('.rw-search')).toBeHidden();
  await page.evaluate(() => window.workspaceTest.largeDocument(100 * 1024, true)); await clickTool(page, '源文替换');
  await search.fill('needle'); await expect(page.getByRole('button', { name: '全部替换', exact: true })).toBeEnabled();
  await page.getByRole('textbox', { name: '替换为', exact: true }).fill('found'); await page.getByRole('button', { name: '全部替换', exact: true }).click();
  await expect(page.locator('.rw-search output')).toHaveText('无匹配');
  const commitMs = await page.locator('.rw-search output').evaluate(node => Number((node as HTMLElement).dataset.replaceCommitMs)); expect(commitMs).toBeLessThan(50);
  await testInfo.attach('source-search-performance', { body: JSON.stringify({ measures, replace100KiBCommitMs: commitMs }, null, 2), contentType: 'application/json' });
});

test('Markdown/HTML tools use the same buffer history and HTML formatter rejection preserves raw source', async ({ page }) => {
  await selectTitle(page);
  await page.keyboard.press('ControlOrMeta+b'); expect(await sourceText(page)).toContain('**Heading**');
  await page.keyboard.press('ControlOrMeta+z'); expect(await page.evaluate(() => window.workspaceTest.buffers.get('md').dirty)).toBe(false);
  await page.evaluate(() => window.workspaceTest.set('html', { mode: 'source' })); const original = await page.evaluate(() => window.workspaceTest.buffers.get('html').state.doc.toString());
  await clickTool(page, '包裹 HTML 标签'); await page.getByRole('textbox', { name: '标签名' }).fill('section'); await page.locator('.rw-popover').getByRole('button', { name: '插入', exact: true }).click();
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('html').state.doc.toString())).toContain('<section></section>'); await clickTool(page, '撤销');
  await clickTool(page, '格式化源文'); await expect(page.locator('.rw-feedback')).toContainText('protected HTML structure');
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('html').state.doc.toString())).toBe(original);
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('html').dirty)).toBe(false);
});

test('a delayed HTML tool does not reopen its form after switching documents', async ({ page }) => {
  let release!: () => void;
  let requested = false;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/src/ui/html-edit-tool.ts*', async route => {
    requested = true;
    await held;
    await route.continue();
  });
  await page.evaluate(() => window.workspaceTest.set('html', { mode: 'source' }));
  await clickTool(page, '包裹 HTML 标签');
  await expect.poll(() => requested).toBe(true);
  try {
    await expect(page.getByRole('dialog', { name: '包裹 HTML 标签' })).toHaveAttribute('aria-busy', 'true');
    await page.evaluate(() => window.workspaceTest.set('md'));
  } finally { release(); }
  await expect(page.getByRole('dialog', { name: '包裹 HTML 标签' })).toBeHidden();
  await page.evaluate(() => window.workspaceTest.set('html', { mode: 'source' }));
  await clickTool(page, '包裹 HTML 标签');
  await expect(page.getByRole('textbox', { name: '标签名' })).toBeFocused();
});

test('diagnostics remain document scoped, do not focus on arrival, and occupy no body space', async ({ page }) => {
  const bodyHeight = await page.locator('.rw-body').evaluate(node => node.clientHeight);
  await page.locator('.cm-content').focus();
  await page.evaluate(() => {
    const h = window.workspaceTest;
    h.diagnostics.add({ documentId: 'other', category: 'save', code: 'SAVE_FAILED', severity: 'error', message: 'other file save failed' });
    h.diagnostics.begin({ documentId: 'md', category: 'parse', bufferRevision: 1, generation: 1, requestId: 'parse1' });
    for (let i = 0; i < 60; i++) h.diagnostics.add({ documentId: 'md', category: 'parse', bufferRevision: 1, generation: 1, requestId: 'parse1', code: 'SYNTAX', severity: 'error', message: `syntax ${i}`, location: { line: i + 1 } });
  });
  const trigger = page.getByRole('button', { name: '文档异常：60 项' });
  const popup = page.getByRole('dialog', { name: '诊断', exact: true });
  await expect(page.locator('.cm-content')).toBeFocused();
  await expect(popup).toBeHidden();
  await expect(trigger).toHaveCSS('width', '26px');
  await expect(trigger).toHaveCSS('color', await page.locator('.rw-modes button').first().evaluate(node => getComputedStyle(node).color));
  await trigger.click();
  await expect(popup).toBeVisible();
  expect(await popup.evaluate(node => node.getBoundingClientRect().height)).toBeLessThanOrEqual(360);
  expect(await page.locator('.rw-body').evaluate(node => node.clientHeight)).toBe(bodyHeight); await expect(popup).not.toContainText('other file');
  await page.keyboard.press('Escape'); await expect(popup).toBeHidden();
  await page.evaluate(() => window.workspaceTest.set('other')); await page.getByRole('button', { name: '文档异常：1 项' }).click(); await expect(popup).toContainText('other file save failed');
});

test('HTML toolbar exposes Insert directly and returns to the editor after insertion', async ({ page }) => {
  await page.evaluate(() => window.workspaceTest.set('html', { mode: 'source' }));
  await page.setViewportSize({ width: 800, height: 560 });
  await expect(page.locator('.rw-toolbar').getByRole('button', { name: '插入' })).toBeInViewport({ ratio: 1 });
  const overflow = await page.evaluate(() => ({ height: document.querySelector('.rw-toolbar')!.getBoundingClientRect().height, scroll: document.querySelector('.rw-toolbar')!.scrollWidth, width: document.querySelector('.rw-toolbar')!.clientWidth }));
  expect(overflow.height).toBe(40); expect(overflow.scroll).toBeLessThanOrEqual(overflow.width);
  await clickTool(page, '包裹 HTML 标签');
  await page.getByRole('textbox', { name: '标签名' }).fill('section');
  await page.locator('.rw-popover').getByRole('button', { name: '插入', exact: true }).click();
  await expect(page.locator('.cm-content')).toBeFocused();
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('html').state.doc.toString())).toContain('<section></section>');
});

test('read failure keeps an explicit recoverable empty body without creating a buffer', async ({ page }) => {
  await page.evaluate(() => { const h = window.workspaceTest, entry = { ...h.entries.get('md')!, id: 'missing' }; h.workspace.setDocument(entry, { title: '读取失败', message: '文件无法读取', actions: [{ label: '重新加载', run: () => { h.calls.push('retry-missing'); } }] }); });
  await expect(page.locator('.rw-empty')).toContainText('文件无法读取'); await expect(page.locator('.cm-editor')).toHaveCount(0);
  await page.getByRole('button', { name: '重新加载', exact: true }).click(); expect(await page.evaluate(() => window.workspaceTest.calls)).toContain('retry-missing');
  expect(await page.evaluate(() => window.workspaceTest.buffers.has('missing'))).toBe(false);
});

test('leave dialog returns real choices, traps focus, Escape cancels and restores focus', async ({ page }) => {
  await page.locator('#sidebar').focus(); await page.evaluate(() => window.workspaceTest.leave()); const dialog = page.getByRole('dialog', { name: '保留未保存的修改？' });
  await expect(dialog).toBeVisible(); await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await page.keyboard.press('Tab'); await expect(dialog.getByRole('button', { name: '保存并继续', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab'); await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await page.keyboard.press('Escape'); await expect.poll(() => page.evaluate(() => window.workspaceTest.decision)).toBe('cancel'); await expect(page.locator('#sidebar')).toBeFocused();
  await page.evaluate(() => window.workspaceTest.leave()); await dialog.getByRole('button', { name: '放弃修改', exact: true }).click(); await expect.poll(() => page.evaluate(() => window.workspaceTest.decision)).toBe('discard');
  await page.evaluate(() => window.workspaceTest.leave()); await dialog.getByRole('button', { name: '保存并继续', exact: true }).click(); await expect.poll(() => page.evaluate(() => window.workspaceTest.decision)).toBe('save');
  expect(await page.evaluate(() => window.workspaceTest.calls)).toEqual([]);
});

test('conflict choices are explicit and unknown save outcomes never offer discard', async ({ page }) => {
  for (const [label, result] of [['重新加载', 'reload'], ['覆盖文件', 'overwrite'], ['取消', 'cancel']]) {
    await page.evaluate(() => window.workspaceTest.conflict()); await page.getByRole('dialog', { name: '文件已在 QuickFile 外部更改' }).getByRole('button', { name: label, exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.workspaceTest.decision)).toBe(result);
  }
  await page.evaluate(() => window.workspaceTest.leave('unknown')); const unresolved = page.getByRole('dialog', { name: '保存结果尚未确定' }); await expect(unresolved.getByRole('button')).toHaveCount(1); await expect(unresolved).not.toContainText('放弃');
  await page.evaluate(() => document.querySelector<HTMLDialogElement>('dialog[open]')!.close('discard')); await expect.poll(() => page.evaluate(() => window.workspaceTest.decision)).toBe('cancel');
});

test('disposing the workspace cancels search and keeps dirty buffers and their baselines', async ({ page }) => {
  await page.evaluate(() => window.workspaceTest.workspace.editor.execute({ type: 'insert', text: 'KEEP DRAFT' }));
  await page.evaluate(() => window.workspaceTest.workspace.findCurrent('replace'));
  await page.getByRole('searchbox', { name: '源文查找' }).fill('KEEP');
  const preserved = await page.evaluate(() => {
    const h = window.workspaceTest, before = h.buffers.get('md').state.doc.toString(), base = h.buffers.get('md').baseVersion;
    const disposed = h.workspace.dispose();
    return { disposed, before, after: h.buffers.get('md').state.doc.toString(), base, afterBase: h.buffers.get('md').baseVersion, dirty: h.buffers.get('md').dirty };
  });
  expect(preserved.disposed.accepted).toBe(true); expect(preserved.after).toBe(preserved.before); expect(preserved.afterBase).toBe(preserved.base); expect(preserved.dirty).toBe(true);
  await expect(page.locator('.cm-editor')).toHaveCount(0); await expect(page.locator('.rw-workspace')).toHaveCount(0);
});
