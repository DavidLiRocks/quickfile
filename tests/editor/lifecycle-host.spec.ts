import { expect, test } from '@playwright/test';
test.beforeEach(async ({ page }) => { await page.goto('/tests/editor/lifecycle-host.html'); await page.waitForFunction(() => window.editorLifecycleReady); });

test('mount/switch/unmount keeps language, custom fields, selection, scroll and wrap without duplicate bindings', async ({ page }) => {
  await expect(page.locator('#editor .cm-content span').first()).toBeVisible();
  const initial = await page.evaluate(() => {
    const h = window.editorLifecycle; h.host.view.dispatch({ selection: { anchor: 23, head: 31 } }); h.host.view.scrollDOM.scrollTop = 1300; h.host.view.scrollDOM.scrollLeft = 240;
    return { state: h.state(), top: h.host.view.scrollDOM.scrollTop, left: h.host.view.scrollDOM.scrollLeft };
  });
  expect(initial.state).toMatchObject({ tabSize: 8, marker: 'kept', wrap: false }); expect(initial.top).toBeGreaterThan(1000); expect(initial.left).toBeGreaterThan(100);
  expect(await page.evaluate(() => window.editorLifecycle.host.switchDocument('b'))).toBe(true);
  await page.evaluate(() => window.editorLifecycle.host.setWrap(true));
  await page.evaluate(() => window.editorLifecycle.host.switchDocument('a'));
  await expect.poll(() => page.evaluate(() => window.editorLifecycle.host.view.scrollDOM.scrollTop)).toBeCloseTo(initial.top, 0);
  await expect.poll(() => page.evaluate(() => window.editorLifecycle.host.view.scrollDOM.scrollLeft)).toBeCloseTo(initial.left, 0);
  expect(await page.evaluate(() => window.editorLifecycle.state())).toMatchObject({ selection: initial.state.selection, tabSize: 8, marker: 'kept', wrap: false });
  await expect(page.locator('#editor .cm-content span').first()).toBeVisible();
  await page.evaluate(() => { const h = window.editorLifecycle; h.host.switchDocument('b'); h.host.unmount(); h.mount('b'); h.host.configure(); h.host.configure(); });
  await expect.poll(() => page.evaluate(() => window.editorLifecycle.state().wrap)).toBe(true);
  await expect(page.locator('#editor .cm-editor')).toHaveCount(1);
  await page.evaluate(() => window.editorLifecycle.host.view.dispatch({ selection: { anchor: 16 } }));
  const before = await page.evaluate(() => window.editorLifecycle.buffers.get('b').revision);
  await page.locator('.cm-content').click(); await page.keyboard.press('End'); await page.keyboard.type('X');
  expect(await page.evaluate(() => window.editorLifecycle.buffers.get('b').revision)).toBe(before + 1);
  await page.keyboard.press('Meta+z'); expect(await page.evaluate(() => window.editorLifecycle.state().text)).toBe('const other = 2;');
  const revision = await page.evaluate(() => window.editorLifecycle.buffers.get('b').revision);
  await page.evaluate(() => window.editorLifecycle.host.view.contentDOM.dispatchEvent(new InputEvent('beforeinput', { inputType: 'historyRedo', bubbles: true, cancelable: true })));
  expect(await page.evaluate(() => window.editorLifecycle.buffers.get('b').revision)).toBe(revision + 1);
  await page.evaluate(() => window.editorLifecycle.host.unmount()); await expect(page.locator('.cm-editor')).toHaveCount(0);
});

test('readonly state follows explicit permission updates and external transactions refresh the active view', async ({ page }) => {
  await page.evaluate(() => window.editorLifecycle.host.switchDocument('ro'));
  expect(await page.evaluate(() => window.editorLifecycle.state().editable)).toBe('false');
  const result = await page.evaluate(() => { const h = window.editorLifecycle; h.host.view.dispatch({ changes: { from: 0, insert: 'bad' } }); return h.state().text; }); expect(result).toBe('readonly');
  await page.evaluate(() => { const h = window.editorLifecycle; h.buffers.setWritable('ro', true); h.buffers.apply('ro', { changes: { from: 8, insert: ' OK' } }); });
  expect(await page.evaluate(() => window.editorLifecycle.state())).toMatchObject({ text: 'readonly OK', editable: 'true', tabSize: 8, marker: 'kept' });
  await page.evaluate(() => { const h = window.editorLifecycle, version = h.buffers.captureVersion('ro'); const replacement = h.buffers.prepareFromDisk({ documentId: 'ro', bytes: new TextEncoder().encode('new'), baseVersion: 'new', writable: false }); h.buffers.replaceFromDisk(replacement, { expected: version, discard: version }); });
  expect(await page.evaluate(() => window.editorLifecycle.state())).toMatchObject({ text: 'new', editable: 'false' });
});

test('synthetic composition boundaries block switch/unmount/tools and roll back quota overflow atomically (not physical IME)', async ({ page }) => {
  const start = await page.evaluate(() => {
    const h = window.editorLifecycle; h.host.switchDocument('b'); h.host.view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    h.host.view.dispatch({ changes: { from: 0, to: h.host.view.state.doc.length, insert: '中文😀' } });
    return { switch: h.host.switchDocument('a'), unmount: h.host.unmount(), tool: h.host.execute({ type: 'insert', text: 'bad' }), composing: h.buffers.isComposing('b') };
  });
  expect(start).toMatchObject({ switch: false, unmount: false, tool: { accepted: false, reason: 'COMPOSING' }, composing: true });
  await page.evaluate(() => window.editorLifecycle.host.view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文😀' })));
  await expect.poll(() => page.evaluate(() => window.editorLifecycle.buffers.isComposing('b'))).toBe(false);
  expect(await page.evaluate(() => window.editorLifecycle.state().text)).toBe('中文😀');
  await page.evaluate(() => window.editorLifecycle.host.undo()); expect(await page.evaluate(() => window.editorLifecycle.state().text)).toBe('const other = 2;');
  await page.evaluate(() => {
    const h = window.editorLifecycle; h.host.view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    h.host.view.dispatch({ changes: { from: 0, to: h.host.view.state.doc.length, insert: 'x'.repeat(5 * 1024 * 1024 + 1) } });
    h.host.view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  });
  await expect.poll(() => page.evaluate(() => window.editorLifecycle.buffers.isComposing('b'))).toBe(false);
  expect(await page.evaluate(() => window.editorLifecycle.state().text)).toBe('const other = 2;');
  expect(await page.evaluate(() => window.editorLifecycle.notifications.at(-1))).toBe('DOCUMENT_LIMIT');
});


test('final lifecycle callback may dispose the old host and dispatch synchronous config without changing the preflight plan', async ({ page }) => {
  const result = await page.evaluate(() => {
    const h = window.editorLifecycle; h.buffers.apply('a', { changes: { from: 0, insert: 'draft' } });
    const a = h.buffers.captureVersion('a'), b = h.buffers.captureVersion('b');
    let rejected = false;
    const commit = h.buffers.commitLifecycle([{ expected: a, discard: a }, { expected: b }], () => {
      h.host.configure(); h.host.destroy();
      rejected = !h.buffers.close('a', { expected: a, discard: a }).accepted && !h.buffers.clear({ discard: [a] }).accepted && !h.buffers.dispose({ discard: [a] }).accepted;
      return true;
    });
    return { commit, rejected, mounted: h.host.mounted, ids: h.buffers.list(), falseAlarm: h.notifications.includes('LIFECYCLE_BUSY') };
  });
  expect(result).toEqual({ commit: { accepted: true }, rejected: true, mounted: false, ids: ['ro'], falseAlarm: false });
  await expect(page.locator('.cm-editor')).toHaveCount(0);
});

test('source viewport uses real padded wrapped line geometry with fractional round trips and EOF', async ({ page }) => {
  await page.evaluate(() => {
    const h = window.editorLifecycle; h.host.switchDocument('b'); h.buffers.apply('b', { changes: { from: 0, to: h.host.view.state.doc.length, insert: 'first\n' + 'word '.repeat(400) + '\nlast' } }); h.host.setWrap(true);
  });
  await expect.poll(() => page.evaluate(() => window.editorLifecycle.host.view.lineWrapping)).toBe(true);
  const result = await page.evaluate(() => {
    const viewport = window.editorLifecycle.host.sourceViewport;
    return { geometry: viewport.geometry(), values: [0, 0.5, 1, 1.5, 2, 2.5, 3].map(line => ({ line, y: viewport.lineToY(line), inverse: viewport.yToLine(viewport.lineToY(line)) })) };
  });
  expect(result.geometry.lineCount).toBe(3); expect(result.values[0].y).toBeGreaterThanOrEqual(16);
  for (const value of result.values) expect(value.inverse).toBeCloseTo(value.line, 5);
  const [first, , second, middle, last, , eof] = result.values;
  expect(last.y - second.y).toBeGreaterThan((second.y - first.y) * 10);
  expect(middle.y).toBeCloseTo((second.y + last.y) / 2, 5); expect(eof.y).toBeLessThanOrEqual(result.geometry.scrollHeight);
  await page.evaluate(() => window.editorLifecycle.host.sourceViewport.scrollTo(160));
  await expect.poll(() => page.evaluate(() => window.editorLifecycle.host.sourceViewport.geometry().scrollTop)).toBeCloseTo(160, 0);
  expect(await page.evaluate(() => window.editorLifecycle.host.sourceViewport.yToLine(window.editorLifecycle.host.sourceViewport.lineToY(1.7)))).toBeCloseTo(1.7, 5);
});

test('viewport subscriptions distinguish trusted intent from program scroll and clean up on unmount', async ({ page }) => {
  await page.evaluate(() => {
    const h = window.editorLifecycle; const events: string[] = []; const cleanup = h.host.sourceViewport.subscribe(event => events.push(event));
    Object.assign(window, { viewportEvents: events, viewportCleanup: cleanup });
    h.host.sourceViewport.scrollTo(400, 100);
    h.host.view.scrollDOM.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    h.host.view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { viewportEvents: string[] }).viewportEvents.includes('scroll'))).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { viewportEvents: string[] }).viewportEvents.includes('intent'))).toBe(false);
  await page.locator('.cm-content').click(); await page.keyboard.press('ArrowDown');
  await expect.poll(() => page.evaluate(() => (window as unknown as { viewportEvents: string[] }).viewportEvents.includes('intent'))).toBe(true);
  await page.evaluate(() => window.editorLifecycle.host.setWrap(true));
  await expect.poll(() => page.evaluate(() => (window as unknown as { viewportEvents: string[] }).viewportEvents.includes('layout'))).toBe(true);
  const cleanup = await page.evaluate(() => {
    const w = window as unknown as { viewportEvents: string[]; viewportCleanup: () => void }; w.viewportCleanup(); const before = w.viewportEvents.length;
    const h = window.editorLifecycle; h.host.unmount(); const zero = h.host.sourceViewport.geometry(); h.mount(); h.host.sourceViewport.scrollTo(800);
    return { before, zero };
  });
  expect(cleanup.zero).toEqual({ scrollTop: 0, scrollLeft: 0, clientHeight: 0, scrollHeight: 0, lineCount: 0 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(() => (window as unknown as { viewportEvents: string[] }).viewportEvents.length)).toBe(cleanup.before);
});

test('asynchronous close freeze blocks native DOM text input and new buffers while permitting final lifecycle', async ({ page }) => {
  await page.evaluate(() => {
    const h = window.editorLifecycle; h.host.switchDocument('b'); h.host.view.dispatch({ selection: { anchor: 16 } });
    Object.assign(window, { closeFreezeRelease: h.buffers.freezeMutations() });
  });
  await page.locator('.cm-content').click(); await page.keyboard.press('End'); await page.keyboard.type('X');
  expect(await page.evaluate(() => window.editorLifecycle.state().text)).toBe('const other = 2;');
  await expect(page.locator('.cm-content')).toHaveText('const other = 2;');
  const result = await page.evaluate(() => {
    const h = window.editorLifecycle; let error = '';
    try { h.buffers.open({ documentId: 'late', bytes: new Uint8Array(), writable: true, baseVersion: 'late' }); } catch (cause) { error = (cause as Error).message; }
    const version = h.buffers.captureVersion('b'), closed = h.buffers.close('b', { expected: version });
    return { error, closed, mounted: h.host.mounted, frozen: h.buffers.mutationsFrozen };
  });
  expect(result).toEqual({ error: 'MUTATIONS_FROZEN', closed: { accepted: true }, mounted: false, frozen: true });
  await page.evaluate(() => (window as unknown as { closeFreezeRelease: () => void }).closeFreezeRelease());
});
