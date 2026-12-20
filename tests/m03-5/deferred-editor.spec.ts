import { expect, test, type Page } from '@playwright/test';
import type {} from './deferred-editor-web/entry';
import type {} from '../product-editing/fixture';

const snapshot = (page: Page) => page.evaluate(() => window.deferredEditorTest.snapshot());
test.beforeEach(async ({ page }) => { await page.goto('/tests/m03-5/deferred-editor-web/'); await page.waitForFunction(() => !!window.deferredEditorTest); });

test('Markdown and HTML preview buffers defer their editor until a source-only file opens', async ({ page }) => {
  const result = await page.evaluate(() => {
    const h = window.deferredEditorTest;
    for (const [id, entry] of h.entries) {
      if (entry.kind !== 'markdown' && entry.kind !== 'html') continue;
      if (!h.show(id).accepted || h.workspace.editor.mounted || h.buffers.get(id).state !== h.initialStates.get(id)) throw Error(id);
    }
    return { count: h.buffers.list().length, snapshot: h.snapshot() };
  });
  expect(result.count).toBe(20); expect(result.snapshot).toMatchObject({ mounted: false, count: 0, id: 'html' });
  await expect(page.locator('.rw-preview')).toBeVisible(); await expect(page.getByRole('button', { name: 'Source', exact: true })).toBeEnabled();
  for (const id of ['code', 'text', 'readonly']) {
    await page.evaluate(id => window.deferredEditorTest.show(id, { mode: 'preview' }), id);
    expect(await snapshot(page)).toMatchObject({ id, mounted: true, count: 1, readonly: id === 'readonly', view: { mode: 'source' } });
    await expect(page.locator('.rw-modes')).toBeHidden();
    await expect(page.locator('.rw-preview')).toBeHidden();
  }
});

test('preview capture keeps source line/fraction/X and accepts actual preview position', async ({ page }) => {
  expect(await page.evaluate(() => {
    const h = window.deferredEditorTest, view = h.entries.get('md0')!.viewState;
    return h.workspace.captureView({ ...view, sourceLine: 0, sourceLineRatio: 0, sourceX: 0,
      preview: { id: 'actual-preview', ratio: .3, fallbackRatio: .5 }, previewX: 11 } as typeof view);
  })).toMatchObject({ sourceLine: 64, sourceLineRatio: .4, sourceX: 87, preview: { id: 'actual-preview', ratio: .3 }, previewX: 11 });
  expect((await snapshot(page)).mounted).toBe(false);
});

for (const mode of ['source', 'split'] as const) test(`first ${mode} restores selection, source position, readonly/theme/wrap then reuses one view`, async ({ page }) => {
  await page.evaluate(mode => { const h = window.deferredEditorTest; h.appTheme.setPreference('dark'); h.mode(mode); }, mode);
  await expect.poll(async () => (await snapshot(page)).sourceLine).toBeCloseTo(64.4, 0);
  const first = await snapshot(page);
  expect(first).toMatchObject({ mounted: true, id: 'md0', count: 1, dark: true, wrap: false, readonly: false });
  expect(first.geometry.scrollLeft).toBe(87); expect(first.state?.selection).toMatchObject({ ranges: [{ anchor: 3, head: 8 }] });
  await page.evaluate(() => { const h = window.deferredEditorTest; h.mode('preview'); for (let i = 0; i < 16; i++) h.show(`md${i}`); h.show('md0'); });
  expect(await snapshot(page)).toMatchObject({ mounted: true, viewIdentity: first.viewIdentity, count: 1, id: 'md0' });
});

test('preview wrap changes do not mount, and latest preference applies on first source view', async ({ page }) => {
  await page.evaluate(() => window.deferredEditorTest.workspace.viewCommand('view-wrap'));
  expect(await snapshot(page)).toMatchObject({ mounted: false, view: { wrap: true } });
  await page.evaluate(() => window.deferredEditorTest.mode('source'));
  expect(await snapshot(page)).toMatchObject({ mounted: true, wrap: true });
});

test('HTML source toolbar Undo and Redo preserve pre-mount draft history and baseline', async ({ page }) => {
  await page.evaluate(() => { const h = window.deferredEditorTest; h.show('html'); h.buffers.apply('html', { changes: { from: 0, insert: 'DRAFT' } }); });
  expect((await snapshot(page)).mounted).toBe(false);
  await expect(page.locator('.rw-toolbar').getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await page.evaluate(() => window.deferredEditorTest.mode('source'));
  await page.evaluate(() => window.deferredEditorTest.tool('common.undo'));
  expect(await snapshot(page)).toMatchObject({ mounted: true, state: { dirty: false, baseVersion: 'base-html' } });
  await page.evaluate(() => window.deferredEditorTest.tool('common.redo'));
  expect(await snapshot(page)).toMatchObject({ state: { dirty: true, baseVersion: 'base-html' } });
  expect((await snapshot(page)).state?.text).toMatch(/^DRAFT/);
  await expect(page.locator('.rw-toolbar').getByRole('button', { name: /^Save/ })).toHaveCount(0);
});

test('preview find keeps preview port; replace mounts source and all replacements undo once', async ({ page }) => {
  await page.evaluate(() => window.deferredEditorTest.workspace.findCurrent('find'));
  expect((await snapshot(page)).mounted).toBe(false); expect(await page.evaluate(() => window.deferredEditorTest.calls)).toContain('find:md0');
  await page.evaluate(() => window.deferredEditorTest.workspace.findCurrent('replace'));
  expect(await snapshot(page)).toMatchObject({ mounted: true, view: { mode: 'source' } });
  await page.locator('.rw-search input[type="search"]').fill('hello'); await expect(page.locator('.rw-search output')).toContainText('220');
  await page.locator('.rw-search input[type="text"]').fill('FOUND'); await page.locator('.rw-search-row button').last().click();
  await expect.poll(async () => (await snapshot(page)).state?.text.includes('FOUND')).toBe(true);
  await page.keyboard.press('Escape'); await page.locator('.cm-content').press('ControlOrMeta+z');
  expect(await page.evaluate(() => window.deferredEditorTest.buffers.get('md0').state.doc.toString() === window.deferredEditorTest.originals.get('md0'))).toBe(true);
});

test('source-only files show the editing toolbar without go-line', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 560 });
  for (const id of ['text', 'code']) {
    await page.evaluate(id => window.deferredEditorTest.show(id), id);
    await expect(page.locator('.rw-toolbar').getByRole('button', { name: 'Wrap Lines' })).toBeInViewport({ ratio: 1 });
    await expect(page.locator('button[data-label="Go To Source Line"]')).toHaveCount(0);
  }
});

test('code format keeps CAS/Undo and late result cannot edit a different document', async ({ page }) => {
  await page.evaluate(() => { const h = window.deferredEditorTest; h.show('code'); h.tool('toolbar.format'); });
  await expect.poll(async () => (await snapshot(page)).state?.dirty).toBe(true);
  expect((await snapshot(page)).state?.text).toBe('{\n  "value": 1\n}\n');
  await page.evaluate(() => { const h = window.deferredEditorTest; h.tool('common.undo'); h.delayFormat(); h.tool('toolbar.format'); h.show('md1'); h.finishFormat(); });
  expect(await page.evaluate(() => window.deferredEditorTest.buffers.get('code').state.doc.toString())).toBe('{"value":1}');
  expect((await snapshot(page)).id).toBe('md1');
});

test('readonly before mount and clean external replace preserve exact current state', async ({ page }) => {
  await page.evaluate(() => window.deferredEditorTest.show('readonly'));
  expect(await snapshot(page)).toMatchObject({ readonly: true, state: { dirty: false } });
  await expect(page.locator('.rw-source .cm-content')).toHaveAttribute('contenteditable', 'false');
  await page.evaluate(() => {
    const h = window.deferredEditorTest; h.show('md1'); const expected = h.buffers.captureVersion('md1');
    const prepared = h.buffers.prepareFromDisk({ documentId: 'md1', kind: 'markdown', writable: false, baseVersion: 'new-base', bytes: new TextEncoder().encode('REPLACED clean text') });
    const result = h.buffers.replaceFromDisk(prepared, { expected }); if (!result.accepted) throw Error(result.reason);
  });
  expect(await snapshot(page)).toMatchObject({ readonly: true, state: { text: 'REPLACED clean text', baseVersion: 'new-base', dirty: false } });
});

test('first mount uses a replacement made while no source view existed', async ({ page }) => {
  await page.evaluate(() => {
    const h = window.deferredEditorTest, expected = h.buffers.captureVersion('md0');
    const prepared = h.buffers.prepareFromDisk({ documentId: 'md0', kind: 'markdown', writable: true, baseVersion: 'replaced-before-mount', bytes: new TextEncoder().encode('new hello source') });
    if (!h.buffers.replaceFromDisk(prepared, { expected }).accepted) throw Error('replace'); h.mode('split');
  });
  expect(await snapshot(page)).toMatchObject({ mounted: true, state: { text: 'new hello source', baseVersion: 'replaced-before-mount', dirty: false } });
});

test('first-mounted IME blocks mode/switch/dispose and commits one undoable composition', async ({ page }) => {
  await page.evaluate(() => { const h = window.deferredEditorTest; h.mode('source'); const host = h.workspace.editor; host.view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); host.view.dispatch({ changes: { from: 0, insert: 'IME' }, userEvent: 'input.type.compose' }); });
  expect(await page.evaluate(() => { const h = window.deferredEditorTest; return [h.show('md1'), h.workspace.setDocument(null), h.workspace.dispose()]; })).toEqual(Array.from({ length: 3 }, () => ({ accepted: false, reason: 'COMPOSING' })));
  await page.evaluate(() => window.deferredEditorTest.workspace.editor.view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await expect.poll(() => page.evaluate(() => window.deferredEditorTest.buffers.isComposing('md0'))).toBe(false);
  await page.locator('.cm-content').press('ControlOrMeta+z');
  expect(await page.evaluate(() => window.deferredEditorTest.buffers.get('md0').state.doc.toString() === window.deferredEditorTest.originals.get('md0'))).toBe(true);
});

test('pending source restoration never applies to a superseding document or later selection', async ({ page }) => {
  await page.evaluate(() => { const h = window.deferredEditorTest; h.mode('source'); h.show('md1', { mode: 'source', sourceLine: 0, sourceLineRatio: 0, sourceX: 0 }); h.workspace.editor.view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true }); });
  await expect.poll(async () => (await snapshot(page)).sourceLine).toBeLessThan(2);
  expect((await snapshot(page)).id).toBe('md1');
  expect(await page.evaluate(() => window.deferredEditorTest.workspace.dispose())).toEqual({ accepted: true });
  await expect(page.locator('.rw-source .cm-editor')).toHaveCount(0);
});

test('actual EditingRuntime captures a ready preview without a physical source view', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html'); await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(async () => { const h = window.productTest; h.update('md', '# Current preview\n\nreadable body'); await h.open(['md']); });
  await expect(page.locator('.qf-md-preview')).toContainText('Current preview');
  await expect.poll(() => page.evaluate(() => window.productTest.app().editing!.capture())).not.toBeNull();
  expect(await page.evaluate(() => ({ mounted: window.productTest.app().editing!.workspace.editor.mounted, id: window.productTest.app().editing!.workspace.documentId }))).toEqual({ mounted: false, id: 'md' });
  await page.locator('.rw-modes button').first().click(); await expect(page.locator('.rw-source .cm-editor')).toHaveCount(1);
  await page.evaluate(() => window.productTest.app().dispose());
});

for (const mode of ['source', 'split'] as const) test(`actual preview navigation survives first ${mode} mount and captures independent source position`, async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html'); await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(async () => {
    const h = window.productTest;
    h.update('other', '# Start\n\n' + Array.from({ length: 35 }, (_, i) => `## Chapter ${i}\n\n${'Reading paragraph. '.repeat(18)}\n\n`).join(''));
    await h.open(['other']);
  });
  await expect(page.locator('.qf-md-preview')).toContainText('Chapter 12');
  await page.locator('.floating-outline-rail').hover();
  await page.locator('.floating-outline-list').getByRole('button', { name: 'Chapter 12', exact: true }).click();
  expect(await page.evaluate(() => window.productTest.app().editing!.workspace.editor.mounted)).toBe(false);
  await page.locator('.rw-modes button').nth(mode === 'source' ? 0 : 1).click();
  await expect.poll(() => page.locator('.rw-source .cm-scroller').evaluate(node => node.scrollTop)).toBeGreaterThan(100);
  const before = await page.evaluate(() => window.productTest.app().editing!.capture());
  await page.locator('.rw-modes button').last().click();
  expect(await page.evaluate(() => window.productTest.app().editing!.capture())).toMatchObject({ sourceLine: before && 'sourceLine' in before ? before.sourceLine : -1 });
  await page.evaluate(() => window.productTest.app().dispose());
});

test('Markdown shortcuts keep selection/history across first mount and preview reuse', async ({ page }) => {
  await page.evaluate(() => window.deferredEditorTest.mode('source'));
  const editor = page.locator('.cm-content');
  await editor.press('ControlOrMeta+b');
  await expect.poll(async () => (await snapshot(page)).state?.text.slice(0, 24)).toContain('lin**e 0:** hello');
  await page.evaluate(() => { const h = window.deferredEditorTest; h.mode('preview'); h.mode('source'); });
  await editor.press('ControlOrMeta+z');
  await editor.press('ControlOrMeta+]');
  await expect.poll(async () => (await snapshot(page)).state?.text.slice(0, 24)).toMatch(/^\s+line 0/);
  await editor.press('ControlOrMeta+z');
  expect(await page.evaluate(() => window.deferredEditorTest.buffers.get('md0').state.doc.toString() === window.deferredEditorTest.originals.get('md0'))).toBe(true);
});

test('first HTML source mount retains forced no-wrap and tag command is undoable', async ({ page }) => {
  await page.evaluate(() => { const h = window.deferredEditorTest; h.show('html', { wrap: true }); h.mode('source'); h.tool('menu.insert'); });
  await page.getByRole('menuitem', { name: /Wrap in HTML Tag/ }).click();
  expect(await snapshot(page)).toMatchObject({ mounted: true, wrap: false, view: { wrap: false } });
  await page.locator('.rw-popover form input').first().fill('section'); await page.locator('.rw-popover form button').click();
  expect((await snapshot(page)).state?.text).toContain('<section>');
  await page.evaluate(() => window.deferredEditorTest.tool('common.undo'));
  expect((await snapshot(page)).state?.text).toBe('<p>hello HTML</p>');
});

test('search shortcuts work on the first text buffer, after switching and after reload', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(async () => {
    window.productTest.update('plain', 'first word');
    await window.productTest.open(['plain']);
  });
  const editor = page.locator('.rw-source .cm-content');
  const selectWord = async (word: string) => {
    await expect(editor).toContainText(word);
    await page.evaluate(() => {
      const view = window.productTest.app().editing!.workspace.editor.view;
      view.dispatch({ selection: { anchor: 1 } });
      view.focus();
    });
    await page.keyboard.press('ControlOrMeta+d');
    await expect.poll(() => page.evaluate(() => {
      const { state } = window.productTest.app().editing!.workspace.editor.view;
      return state.sliceDoc(state.selection.main.from, state.selection.main.to);
    })).toBe(word);
  };
  await selectWord('first');
  await page.evaluate(() => window.productTest.open(['code']));
  await expect(editor).toContainText('value');
  await page.evaluate(() => window.productTest.app().activate('plain'));
  await selectWord('first');
  await page.evaluate(async () => {
    window.productTest.update('plain', 'reloaded word');
    await window.productTest.app().reload();
  });
  await selectWord('reloaded');
  await page.evaluate(() => window.productTest.app().dispose());
});

test('actual plain text editor captures its visible source line and restores it on return', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html'); await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(async () => { const h = window.productTest; h.update('plain', 'Plain hello line\n'.repeat(500)); await h.open(['plain']); });
  const source = page.locator('.rw-source .cm-scroller'); await expect(source).toBeVisible();
  await source.hover(); await page.mouse.wheel(0, 1400);
  await expect.poll(() => source.evaluate(node => node.scrollTop)).toBeGreaterThan(1000);
  const captured = await page.evaluate(() => window.productTest.app().editing!.capture());
  expect(captured).toMatchObject({ mode: 'source', driver: 'source', kind: 'text' });
  expect(captured && 'sourceLine' in captured && captured.sourceLine).toBeGreaterThan(30);
  await page.evaluate(() => window.productTest.open(['code']));
  await expect(source).toContainText('value');
  await page.evaluate(() => window.productTest.app().activate('plain'));
  await expect.poll(() => source.evaluate(node => node.scrollTop)).toBeGreaterThan(1000);
  await page.evaluate(() => window.productTest.app().dispose());
});
