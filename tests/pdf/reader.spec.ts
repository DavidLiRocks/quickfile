import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';
test.use({ locale: 'en-US' });
async function ready(page: Page) {
  await page.goto('/tests/pdf/fixture.html'); await expect(page.locator('#reader')).toHaveAttribute('data-ready', 'true');
}
test('200-page range input prepares hidden staging, copies selectable text, and bounds layers', async ({ page }) => {
  const requests: string[] = []; page.on('request', request => requests.push(request.url()));
  await ready(page);
  await page.evaluate(() => window.pdfTest.open('range', true));
  let stats = await page.evaluate(() => window.pdfTest.stats());
  expect(stats.canvases.some(canvas => canvas.page === 1 && canvas.state === 'ready')).toBe(true);
  expect(stats.text).toContain('Selectable offline text 1'); expect(stats.dark).toBeGreaterThan(100);
  expect(stats.size).toBeGreaterThan(9.5 * 1024 * 1024); expect(stats.readBytes).toBeLessThan(stats.size / 3);
  expect(Math.max(...stats.reads.map(read => read.length))).toBeLessThanOrEqual(1024 * 1024);
  await page.evaluate(() => window.pdfTest.commit());
  const text = page.locator('[data-page="1"] .qf-pdf-text span').first(); await expect(text).toBeVisible();
  const rect = await text.boundingBox(); expect(rect!.width).toBeGreaterThan(100);
  await page.mouse.move(rect!.x + 1, rect!.y + rect!.height / 2); await page.mouse.down();
  await page.mouse.move(rect!.x + rect!.width - 1, rect!.y + rect!.height / 2, { steps: 12 }); await page.mouse.up();
  const picked = await text.evaluate(element => {
    const selection = window.getSelection()!;
    const layer = element.closest('.qf-pdf-text')!;
    return { text: selection.toString(), inTextLayer: layer.contains(selection.anchorNode) && layer.contains(selection.focusNode) };
  });
  expect(picked.text).toContain('QuickFile');
  expect(picked.inTextLayer).toBe(true);
  await page.evaluate(() => window.pdfTest.navigate({ kind: 'pdf', page: 150, x: null, y: null }));
  await expect.poll(async () => (await page.evaluate(() => window.pdfTest.stats())).view?.page).toBe(150);
  await expect(page.locator('[data-page="150"]')).toHaveAttribute('data-state', 'ready');
  stats = await page.evaluate(() => window.pdfTest.stats());
  expect(stats.canvases.every(canvas => canvas.page >= 148 && canvas.page <= 153 && canvas.pixels <= 8_000_000)).toBe(true);
  expect(stats.canvases.length).toBeLessThanOrEqual(6); expect(await page.locator('[data-page="1"] canvas').count()).toBe(0);
  expect(requests.every(url => url.startsWith('http://127.0.0.1:1434/') || url.startsWith('blob:'))).toBe(true);
});
test('renders PDF previews and extracts search text on WebKit without recent PDF.js APIs', async ({ page }) => {
  await page.addInitScript(() => {
    const removeRecentApis = () => {
      Reflect.deleteProperty(Uint8Array.prototype, 'toHex');
      Reflect.deleteProperty(Map.prototype, 'getOrInsertComputed');
    };
    removeRecentApis();
    const NativeBlob = Blob;
    window.Blob = class extends NativeBlob {
      constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
        const isolated = parts?.some(part => typeof part === 'string' && part.includes('const actionName = actionType.name;'));
        super(isolated ? [`(${removeRecentApis.toString()})();\n`, ...parts!] : parts, options);
      }
    };
  });
  await ready(page);
  await page.evaluate(() => window.pdfTest.navigate({ kind: 'pdf', page: 2, x: null, y: null }));
  await expect(page.locator('[data-page="2"]')).toHaveAttribute('data-state', 'ready');
  const preview = await page.evaluate(() => window.pdfTest.stats());
  expect(preview.text).toContain('Selectable offline text 2');
  expect(preview.dark).toBeGreaterThan(100);

  const found = await page.evaluate(() => window.pdfTest.extractSearchText());
  expect(found.status).toBe('complete');
  expect(found.text).toContain('Selectable offline text 4');
  expect(found.ranges).toBeGreaterThan(1);
  expect(await page.evaluate(() => window.PDF_ACTIVE_EXECUTED)).toBeUndefined();
  await page.evaluate(() => window.pdfTest.dispose());
  expect((await page.evaluate(() => window.pdfTest.stats())).workers).toBe(0);
});

test('page controls, mixed and rotated pages, zoom, repeated restore and resize retain anchors', async ({ page }) => {
  await ready(page);
  const input = page.getByRole('textbox', { name: 'PDF page number' }); await input.fill('0'); await input.press('Enter');
  await expect(input).toHaveValue('1'); await expect(page.getByRole('status')).toContainText('Enter an integer page number');
  await input.fill('8'); await input.press('Enter'); await expect(page.locator('[data-page="8"]')).toHaveAttribute('data-state', 'ready');
  await input.blur();
  await page.getByRole('button', { name: 'Next Page' }).click();
  await expect.poll(async () => (await page.evaluate(() => window.pdfTest.stats())).view?.page).toBe(9);
  await page.getByRole('button', { name: 'Previous Page' }).click();
  await expect.poll(async () => (await page.evaluate(() => window.pdfTest.stats())).view?.page).toBe(8);
  await page.evaluate(() => window.pdfTest.restore({ kind: 'pdf', page: 10, pageRatio: .35, zoom: { mode: 'fixed', value: 1 } }));
  for (const value of [.5, 2, 'fit-width'] as const) {
    await page.evaluate(value => window.pdfTest.zoom(value), value);
    const stats = await page.evaluate(() => window.pdfTest.stats()); expect(stats.view?.page).toBe(10); expect(stats.view?.pageRatio).toBeCloseTo(.35, 2);
    expect(stats.text).toContain('Selectable offline text 10'); expect(stats.canvases.every(canvas => canvas.pixels <= 8_000_000)).toBe(true);
    const bounds = await page.locator('[data-page="10"] .qf-pdf-text span').first().boundingBox();
    const pageBounds = await page.locator('[data-page="10"]').boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(pageBounds!.x); expect(bounds!.y).toBeGreaterThanOrEqual(pageBounds!.y);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(pageBounds!.x + pageBounds!.width + 2);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(pageBounds!.y + pageBounds!.height + 2);
  }
  const saved = await page.evaluate(() => window.pdfTest.capture());
  await page.setViewportSize({ width: 830, height: 800 });
  await page.evaluate(state => window.pdfTest.restore(state), saved); await page.evaluate(state => window.pdfTest.restore(state), saved);
  const after = await page.evaluate(() => window.pdfTest.capture()); expect(after.page).toBe(saved.page); expect(after.pageRatio).toBeCloseTo(saved.pageRatio, 2);
});
test('Fit page centers the current page through navigation, resize and restore', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.pdfTest.restore({ kind: 'pdf', page: 8, pageRatio: .45, zoom: { mode: 'fixed', value: 1 } }));
  const zoom = page.getByRole('combobox', { name: 'PDF zoom' });
  await zoom.selectOption('fit-page');
  const fits = async (n: number) => {
    await expect.poll(() => page.evaluate(() => window.pdfTest.capture())).toMatchObject({ page: n, zoom: { mode: 'fit-page' } });
    await expect.poll(() => page.locator(`[data-page="${n}"]`).evaluate(el => {
      const rect = el.getBoundingClientRect(), viewport = el.closest('.qf-pdf-scroll')!.getBoundingClientRect();
      return rect.height > 0 && rect.top >= viewport.top && rect.bottom <= viewport.bottom &&
        rect.left >= viewport.left && rect.right <= viewport.right &&
        Math.abs(rect.top + rect.bottom - viewport.top - viewport.bottom) < 2;
    })).toBe(true);
  };
  await fits(8);
  await page.getByRole('button', { name: 'Next Page' }).click();
  await fits(9);
  const saved = await page.evaluate(() => window.pdfTest.capture());
  await page.setViewportSize({ width: 1180, height: 510 });
  await fits(9);
  await page.setViewportSize({ width: 510, height: 900 });
  await fits(9);
  await zoom.selectOption('fit-width');
  await page.evaluate(state => window.pdfTest.restore(state), saved);
  await fits(9);
  await page.setViewportSize({ width: 900, height: 410 });
  await page.evaluate(() => window.pdfTest.navigate({ kind: 'pdf', page: 200, x: null, y: null }));
  await fits(200);
  await page.setViewportSize({ width: 900, height: 920 });
  await fits(200);
});
test('the first page remains usable while the worker is waiting for outline data', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => { window.pdfTest.holdNextOutline(); void window.pdfTest.open('range'); });
  await page.waitForFunction(() => window.pdfTest.outlinePaused());
  await expect(page.locator('#reader')).toHaveAttribute('data-ready', 'true');
  const stats = await page.evaluate(() => window.pdfTest.stats());
  expect(stats.outline).toEqual([]);
  expect(stats.dark).toBeGreaterThan(100);
  expect(stats.text).toContain('Selectable offline text 1');
  await page.evaluate(() => window.pdfTest.resumeOutline());
  await expect.poll(() => page.evaluate(() => window.pdfTest.stats().outline.length)).toBe(4);
  const late = await page.evaluate(() => window.pdfTest.stats());
  expect(late.currentOutline).toBe(late.outline[0].id);
  const published = late.events.filter(event => event.type === 'outline').at(-1);
  expect(published?.outline.flatMap(item => [item.id, ...item.children.map(child => child.id)])).toEqual(late.outline.map(item => item.id));
});
test('a worker failure during staged painting rejects immediately, releases the candidate and allows retry', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.pdfTest.open('range', true));
  await expect(page.locator('[data-page="3"]')).toHaveAttribute('data-state', 'ready');
  const result = page.evaluate(() => {
    window.pdfTest.pausePaint();
    return window.pdfTest.restore({ ...window.pdfTest.capture(), page: 150 })
      .then(() => 'unexpected', error => error.error?.code);
  });
  await page.waitForFunction(() => window.pdfTest.paintPaused());
  await page.evaluate(() => window.pdfTest.failWorker());
  await expect.poll(() => page.evaluate(() => window.pdfTest.stats().workers), { timeout: 3000 }).toBe(0);
  expect(await result).toBe('PDF_LOAD_FAILED');
  expect(await page.evaluate(() => window.pdfTest.stats())).toMatchObject({ canvases: [], urls: 0 });
  await page.evaluate(() => window.pdfTest.open('plain'));
  await expect(page.locator('[data-page="1"] .qf-pdf-text')).toContainText('Selectable offline text 1');
});

test('a failed live worker frees its port and keeps the painted page readable until reload', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.pdfTest.failWorker());
  await expect.poll(() => page.evaluate(() => window.pdfTest.stats().workers), { timeout: 3000 }).toBe(0);
  const retained = await page.evaluate(() => window.pdfTest.stats());
  expect(retained.dark).toBeGreaterThan(100);
  expect(retained.text).toContain('Selectable offline text 1');
  expect(retained.events).toContainEqual(expect.objectContaining({
    type: 'diagnostic', error: expect.objectContaining({ code: 'PDF_LOAD_FAILED', retryable: true }),
  }));
  await page.evaluate(() => window.pdfTest.open('plain'));
  await expect(page.locator('[data-page="1"] .qf-pdf-text')).toContainText('Selectable offline text 1');
  expect(await page.evaluate(() => window.pdfTest.stats().workers)).toBe(1);
});

test('a stalled page restore times out and releases the worker before retry', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.pdfTest.open('range', true));
  // Let the first viewport and its two prefetched neighbors finish before
  // intercepting a paint. Otherwise a neighbor can consume the pause.
  await expect(page.locator('[data-page="3"]')).toHaveAttribute('data-state', 'ready');
  await page.clock.install();
  const result = page.evaluate(() => {
    window.pdfTest.pausePaint();
    const view = window.pdfTest.capture();
    return window.pdfTest.restore({ ...view, page: 150 }).then(() => 'unexpected', e => e.error?.code);
  });
  await page.waitForFunction(() => window.pdfTest.paintPaused());
  await expect(page.locator('[data-page="150"] canvas')).toBeAttached();
  await page.clock.fastForward(30_001);
  await page.clock.fastForward(501);
  expect(await result).toBe('PDF_TIMEOUT');
  await expect.poll(() => page.evaluate(() => window.pdfTest.stats().workers)).toBe(0);
  await page.evaluate(() => window.pdfTest.open('plain'));
  await expect(page.locator('[data-page="1"] .qf-pdf-text')).toContainText('Selectable offline text 1');
});
test('native bookmarks, internal links and trusted external intent ignore active document actions', async ({ page }) => {
  await ready(page);
  await expect.poll(() => page.evaluate(() => window.pdfTest.stats().outline.length)).toBe(4);
  const stats = await page.evaluate(() => window.pdfTest.stats());
  expect(stats.outline.map(item => item.label)).toEqual(['Start', 'Start duplicate', 'Middle', 'Broken bookmark']);
  expect(stats.outline[1].level).toBe(2); expect(stats.outline[3].target).toBeNull(); expect(stats.outline[3].reason).toContain('has no valid target');
  expect(stats.currentOutline).toBe(stats.outline[0].id);
  expect(await page.locator('[data-page="1"] .qf-pdf-link').count()).toBe(2);
  expect(await page.evaluate(() => window.PDF_ACTIVE_EXECUTED)).toBeUndefined();
  const external = page.getByRole('link', { name: /External link:.*https:\/\/example\.com\/reader/u });
  await external.click();
  expect((await page.evaluate(() => window.pdfTest.stats())).intents).toEqual(['https://example.com/reader']);
  await external.evaluate(link => (link as HTMLElement).click());
  expect((await page.evaluate(() => window.pdfTest.stats())).intents).toHaveLength(1);
  await external.focus(); await page.keyboard.press('Enter');
  expect((await page.evaluate(() => window.pdfTest.stats())).intents).toHaveLength(2);
  await page.getByRole('link', { name: 'Go To Page 150' }).focus(); await page.keyboard.press('Enter');
  await expect.poll(async () => (await page.evaluate(() => window.pdfTest.stats())).view?.page).toBe(150);
  const after = await page.evaluate(() => window.pdfTest.stats()); expect(after.currentOutline).toBe(stats.outline[2].id);
});
test('scanned/no-outline documents are readable, errors recover, and disposal cancels all owned workers/canvases', async ({ page }) => {
  await ready(page); await page.evaluate(() => window.pdfTest.open('scan'));
  let stats = await page.evaluate(() => window.pdfTest.stats()); expect(stats.outline).toEqual([]); expect(stats.text).toBe(''); expect(stats.dark).toBeGreaterThan(10_000);
  for (const [sample, code] of [['encrypted', 'PDF_ENCRYPTED'], ['damaged', 'FORMAT_INVALID'], ['pages-limit', 'PAGE_LIMIT'], ['size-limit', 'FILE_TOO_LARGE']] as const) {
    await page.evaluate(kind => window.pdfTest.open(kind), sample);
    stats = await page.evaluate(() => window.pdfTest.stats()); expect(stats.error?.code).toBe(code); expect(stats.workers).toBe(0); expect(stats.urls).toBe(0);
    if (sample === 'size-limit') expect(stats.reads).toHaveLength(0);
  }
  await page.evaluate(() => window.pdfTest.open('plain')); expect((await page.evaluate(() => window.pdfTest.stats())).text).toContain('Selectable offline text 1');
  await page.evaluate(async () => {
    const pending = window.pdfTest.open('range', false, 80); await new Promise(resolve => setTimeout(resolve, 20)); await window.pdfTest.dispose(); await pending;
  });
  await page.evaluate(() => window.pdfTest.dispose()); stats = await page.evaluate(() => window.pdfTest.stats());
  expect(stats.workers).toBe(0); expect(stats.urls).toBe(0); expect(stats.canvases).toEqual([]); expect(stats.released).toBe(true);
});
test('overlapping restores, input blur, short last page, and disposal during mount stay deterministic', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await ready(page);
  await page.evaluate(async () => {
    await Promise.all([
      window.pdfTest.restore({ kind: 'pdf', page: 60, pageRatio: .25, zoom: { mode: 'fixed', value: .5 } }),
      window.pdfTest.restore({ kind: 'pdf', page: 150, pageRatio: .4, zoom: { mode: 'fixed', value: 2 } }),
    ]);
  });
  let state = await page.evaluate(() => window.pdfTest.capture()); expect(state.page).toBe(150); expect(state.pageRatio).toBeCloseTo(.4, 2);
  await page.getByRole('textbox', { name: 'PDF page number' }).focus();
  await page.getByRole('combobox', { name: 'PDF zoom' }).selectOption('1');
  await expect.poll(async () => (await page.evaluate(() => window.pdfTest.capture())).zoom).toEqual({ mode: 'fixed', value: 1 });
  state = await page.evaluate(() => window.pdfTest.capture()); expect(state.page).toBe(150); expect(state.pageRatio).toBeCloseTo(.4, 2);
  await page.evaluate(() => window.pdfTest.open('plain'));
  await page.evaluate(() => window.pdfTest.zoom(.5)); await page.evaluate(() => window.pdfTest.navigate({ kind: 'pdf', page: 3, x: null, y: null }));
  expect((await page.evaluate(() => window.pdfTest.capture())).page).toBe(3);
  // Hold a real renderer dependency so cancellation happens with a canvas task
  // in flight, rather than racing a sub-millisecond mount in the fixture.
  await page.route('**/pdf/standard_fonts/**', async route => { await new Promise(resolve => setTimeout(resolve, 500)); await route.continue(); });
  await page.evaluate(() => { void window.pdfTest.open('range', false, 50); });
  await expect.poll(async () => (await page.evaluate(() => window.pdfTest.stats())).phase).toBe('mount');
  await page.evaluate(() => window.pdfTest.dispose());
  await expect.poll(async () => (await page.evaluate(() => window.pdfTest.stats())).workers).toBe(0);
  expect((await page.evaluate(() => window.pdfTest.stats())).released).toBe(true);
  expect(errors).toEqual([]);
});
test('rotated FitH destinations scroll their mapped horizontal axis and preserve zoom', async ({ page }) => {
  await ready(page);
  for (const scenario of [{ sample: 'range', pdfY: 732 }, { sample: 'rotated-270', pdfY: 60 }] as const) {
    if (scenario.sample !== 'range') await page.evaluate(sample => window.pdfTest.open(sample), scenario.sample);
    await page.evaluate(async pdfY => {
      await window.pdfTest.zoom(2);
      document.querySelector<HTMLElement>('.qf-pdf-scroll')!.scrollLeft = 0;
      await window.pdfTest.navigate({ kind: 'pdf', page: 10, x: null, y: pdfY });
    }, scenario.pdfY);
    const result = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('.qf-pdf-scroll')!;
      const sheet = document.querySelector<HTMLElement>('[data-page="10"]')!;
      const box = scroller.getBoundingClientRect();
      // For the original /Rotate 90 page, PDF y=732 maps to CSS x=732 at
      // scale 1. For /Rotate 270, PDF y=60 maps to x=792-60=732.
      return { left: scroller.scrollLeft, destinationX: sheet.getBoundingClientRect().left + 732 * 2 * 96 / 72,
        viewportLeft: box.left, viewportRight: box.left + scroller.clientWidth, view: window.pdfTest.capture() };
    });
    expect(result.left).toBeGreaterThan(0);
    expect(result.destinationX).toBeGreaterThanOrEqual(result.viewportLeft);
    expect(result.destinationX).toBeLessThanOrEqual(result.viewportRight);
    expect(result.view.page).toBe(10); expect(result.view.pageRatio).toBeCloseTo(0, 2);
    expect(result.view.zoom).toEqual({ mode: 'fixed', value: 2 });

    // On a quarter-turned page, a PDF x-only target specifies the vertical
    // viewport axis. It must not reset an existing horizontal reading position.
    const before = await page.evaluate(async () => {
      const scroller = document.querySelector<HTMLElement>('.qf-pdf-scroll')!;
      scroller.scrollLeft = (scroller.scrollWidth - scroller.clientWidth) * .4;
      const left = scroller.scrollLeft;
      await window.pdfTest.navigate({ kind: 'pdf', page: 10, x: 300, y: null });
      return { left, after: scroller.scrollLeft };
    });
    expect(before.after).toBeCloseTo(before.left, 0);
  }
});
test('zoom keeps the horizontal page coordinate at the viewport center without changing capture/restore fields', async ({ page }) => {
  await ready(page);
  await page.evaluate(async () => {
    await window.pdfTest.restore({ kind: 'pdf', page: 10, pageRatio: .35, zoom: { mode: 'fixed', value: 2 } });
    document.querySelector<HTMLElement>('.qf-pdf-scroll')!.scrollLeft = 300;
  });
  const center = (zoom: number) => page.evaluate(value => {
    const scroller = document.querySelector<HTMLElement>('.qf-pdf-scroll')!;
    const sheet = document.querySelector<HTMLElement>('[data-page="10"]')!;
    return (scroller.getBoundingClientRect().left + scroller.clientWidth / 2 - sheet.getBoundingClientRect().left) / (value * 96 / 72);
  }, zoom);
  const original = await center(2);
  for (const zoom of [1.75, 2]) {
    await page.evaluate(value => window.pdfTest.zoom(value), zoom);
    expect(await center(zoom)).toBeCloseTo(original, 0);
    const state = await page.evaluate(() => window.pdfTest.capture());
    expect(state.page).toBe(10); expect(state.pageRatio).toBeCloseTo(.35, 2);
    expect(Object.keys(state).sort()).toEqual(['kind', 'page', 'pageRatio', 'zoom']);
  }
  await page.evaluate(() => window.pdfTest.zoom('fit-width'));
  expect(await page.locator('.qf-pdf-scroll').evaluate(node => node.scrollLeft)).toBe(0);
  const state = await page.evaluate(() => window.pdfTest.capture());
  await page.evaluate(saved => window.pdfTest.restore(saved), state);
  expect((await page.evaluate(() => window.pdfTest.capture())).pageRatio).toBeCloseTo(.35, 2);
});
test('WebKit pinch keeps the visible PDF point fixed and redraws once input settles', async ({ page }) => {
  await ready(page);
  const sheet = page.locator('[data-page="2"]');
  await expect(sheet).toHaveAttribute('data-state', 'ready');
  const result = await sheet.evaluate(async node => {
    const scroller = node.closest<HTMLElement>('.qf-pdf-scroll')!;
    // The viewport starts on page 1, but the gesture is over page 2.
    scroller.scrollTop = (node as HTMLElement).offsetTop - 200;
    const box = scroller.getBoundingClientRect();
    const clientX = box.left + scroller.clientWidth * .43, clientY = box.top + 330;
    const sample = () => {
      const rect = node.getBoundingClientRect();
      return { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height, width: rect.width };
    };
    const gesture = (type: string, scale: number, target: EventTarget = node) => {
      const event = Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY }), { scale });
      target.dispatchEvent(event); return event.defaultPrevented;
    };
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -100, clientX, clientY });
    const before = sample(), canvas = node.querySelector('canvas');
    const start = gesture('gesturestart', 1);
    node.dispatchEvent(wheel);
    const change = gesture('gesturechange', 1.1);
    gesture('gesturechange', 1.25);
    // End can land on the toolbar if the pointer leaves the scrolling region.
    const end = gesture('gestureend', 1.25, document.querySelector('.qf-pdf-controls')!);
    await new Promise(requestAnimationFrame);
    const saved = window.pdfTest.capture();
    const published = window.pdfTest.stats().events.filter(event => event.type === 'view').at(-1)?.viewState;
    return { before, after: sample(), reused: canvas === node.querySelector('canvas'), saved, published, prevented: [start, wheel.defaultPrevented, change, end] };
  });
  expect(result.prevented).toEqual([true, true, true, true]);
  expect(result.reused).toBe(true);
  expect(result.after.width).toBeCloseTo(result.before.width * 1.25, 0);
  expect(result.after.x).toBeCloseTo(result.before.x, 3);
  expect(result.after.y).toBeCloseTo(result.before.y, 3);
  expect(result.saved.zoom).toEqual({ mode: 'fixed', value: expect.closeTo(result.before.width / 816 * 1.25, 5) });
  expect(result.published).toEqual(result.saved);
  await expect(page.getByRole('combobox', { name: 'PDF zoom' })).toHaveValue(String(result.saved.zoom.mode === 'fixed' && result.saved.zoom.value));
  await expect.poll(() => sheet.locator('canvas').evaluate(canvas => parseFloat(canvas.style.width))).toBeCloseTo(result.after.width, 1);
  await expect(sheet).toHaveAttribute('data-state', 'ready');
  await page.evaluate(async saved => { await window.pdfTest.zoom('fit-width'); await window.pdfTest.restore(saved); }, result.saved);
  const restored = await page.evaluate(() => window.pdfTest.capture());
  expect(restored.page).toBe(result.saved.page);
  expect(restored.pageRatio).toBeCloseTo(result.saved.pageRatio, 2);
  expect(restored.zoom).toEqual(result.saved.zoom);
});

test('PDF scrolling recovers without blur when WebKit misses gestureend', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.pdfTest.open('plain'));
  await page.evaluate(() => window.pdfTest.zoom(1));
  const scroller = page.locator('.qf-pdf-scroll');
  await page.clock.install();
  for (const [scale, zoom] of [[2, 2], [1.2, 2], [.5, 1]]) {
    await scroller.dispatchEvent('gesturestart', { clientX: 400, clientY: 300 });
    // Holding the fingers still must not end a pinch that then resumes.
    await page.clock.fastForward(500);
    const overlap = await scroller.evaluate((node, scale) => {
      const init = { bubbles: true, cancelable: true, clientX: 400, clientY: 300 };
      node.dispatchEvent(Object.assign(new MouseEvent('gesturechange', init), { scale }));
      const wheel = new WheelEvent('wheel', { ...init, deltaY: 40 });
      node.dispatchEvent(wheel);
      return wheel.defaultPrevented;
    }, scale);
    expect(overlap).toBe(true);
    await expect.poll(() => page.evaluate(() => window.pdfTest.capture().zoom)).toEqual({ mode: 'fixed', value: zoom });
    // Omit gestureend, including at the zoom limit where no repaint is queued.
    await page.clock.fastForward(500);
    await expect(page.locator('.qf-pdf-page[data-state="ready"]')).toHaveCount(3);
    await scroller.hover();
    const before = await scroller.evaluate(node => node.scrollTop);
    await page.mouse.wheel(0, 200);
    await expect.poll(() => scroller.evaluate(node => node.scrollTop)).toBeGreaterThan(before);
    expect(await page.evaluate(() => window.pdfTest.capture().zoom)).toEqual({ mode: 'fixed', value: zoom });
  }
});

test('ctrl-wheel pinch respects PDF zoom limits and plain wheel still scrolls', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.pdfTest.zoom(1));
  const scroller = page.locator('.qf-pdf-scroll');
  await scroller.hover(); await page.mouse.wheel(0, 200);
  await expect.poll(() => scroller.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  const zoom = () => page.evaluate(() => window.pdfTest.capture().zoom);
  expect(await zoom()).toEqual({ mode: 'fixed', value: 1 });
  const pinch = (deltaY: number, repeat = 1) => scroller.evaluate((node, { deltaY, repeat }) => {
    const box = node.getBoundingClientRect();
    const events = Array.from({ length: repeat }, () => {
      const event = new WheelEvent('wheel', { deltaY, ctrlKey: true, cancelable: true, bubbles: true, clientX: box.left + 450, clientY: box.top + 200 });
      node.dispatchEvent(event); return event.defaultPrevented;
    });
    return events.every(Boolean);
  }, { deltaY, repeat });
  expect(await pinch(-100, 2)).toBe(true);
  await expect.poll(zoom).toEqual({ mode: 'fixed', value: expect.closeTo(Math.exp(.4), 6) });
  expect(await pinch(-500)).toBe(true);
  await expect.poll(zoom).toEqual({ mode: 'fixed', value: 2 });
  expect(await pinch(500, 2)).toBe(true);
  await expect.poll(zoom).toEqual({ mode: 'fixed', value: .5 });
});

test('PDF zoom buttons step from a continuous pinch to the next preset in either direction', async ({ page }) => {
  await ready(page);
  const zoom = page.getByRole('combobox', { name: 'PDF zoom' });
  const scroller = page.locator('.qf-pdf-scroll');
  for (const [button, target] of [['Zoom In', '1.25'], ['Zoom Out', '1.1']] as const) {
    await zoom.selectOption('1');
    await scroller.dispatchEvent('wheel', { ctrlKey: true, deltaY: -75 });
    await expect(zoom.locator('option:checked')).toHaveText('116%');
    await page.getByRole('button', { name: button, exact: true }).click();
    await expect(zoom).toHaveValue(target);
  }
  // A continuous scale displayed as 110% should not take a second click to leave 110%.
  await page.evaluate(() => window.pdfTest.zoom(1.104));
  await page.getByRole('button', { name: 'Zoom Out', exact: true }).click();
  await expect(zoom).toHaveValue('1');
});

test('pinch repaint keeps the previous bitmap visible until the new canvas is painted', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.pdfTest.open('plain'));
  await expect(page.locator('.qf-pdf-page[data-state="ready"]')).toHaveCount(3);
  const sheet = page.locator('[data-page="1"]');
  const canvas = sheet.locator('canvas');
  const original = await sheet.evaluateHandle(node => node.querySelector('canvas')!);
  const originalState = () => original.evaluate(node => ({ connected: node.isConnected, width: node.width }));
  const { width: originalWidth } = await originalState();
  const pinch = (deltaY: number) => sheet.evaluate((node, delta) => {
    window.pdfTest.pausePaint();
    const box = node.getBoundingClientRect();
    node.dispatchEvent(new WheelEvent('wheel', { deltaY: delta, ctrlKey: true, cancelable: true, bubbles: true,
      clientX: box.left + 400, clientY: box.top + 200 }));
  }, deltaY);

  await pinch(-50);
  await expect.poll(() => page.evaluate(() => window.pdfTest.paintPaused())).toBe(true);
  await expect(sheet).toHaveAttribute('data-state', 'rendering');
  expect(await originalState()).toEqual({ connected: true, width: originalWidth });
  await expect(canvas).toHaveCount(1);
  await expect(canvas).toBeVisible();
  expect(await page.evaluate(() => window.pdfTest.stats().dark)).toBeGreaterThan(100);

  await page.evaluate(() => window.pdfTest.resumePaint());
  await expect(sheet).toHaveAttribute('data-state', 'ready');
  expect(await originalState()).toEqual({ connected: false, width: 0 });
  expect(await canvas.evaluate(node => (node as HTMLCanvasElement).width)).toBeGreaterThan(originalWidth);
  await expect(page.locator('.qf-pdf-page[data-state="ready"]')).toHaveCount(3);

  await pinch(50);
  await expect.poll(() => page.evaluate(() => window.pdfTest.paintPaused())).toBe(true);
  await page.evaluate(() => window.pdfTest.dispose());
  expect(await page.evaluate(() => window.pdfTest.stats())).toMatchObject({ canvases: [], released: true, workers: 0 });
});

test('hard termination removes loaded PDF fonts/filters and preserves other instance DOM ownership', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.pdfTest.open('filtered'));
  const ownership = await page.evaluate(() => window.pdfTest.probeResourceOwnership());
  expect(ownership.isolated).toBe(true); expect(ownership.lateBlocked).toBe(true); expect(ownership.baselinePreserved).toBe(true);
  expect(ownership.afterFonts).toBe(ownership.beforeFonts);
  const result = await page.evaluate(async () => {
    const fonts = [...document.fonts], filters = [...document.querySelectorAll('filter')];
    window.pdfTest.stallTerminate();
    const start = performance.now(); await window.pdfTest.dispose();
    return { initialFonts: fonts.length, remainingFonts: fonts.filter(font => document.fonts.has(font)).length,
      initialFilters: filters.length, remainingFilters: filters.filter(filter => filter.isConnected).length,
      elapsed: performance.now() - start, stats: window.pdfTest.stats() };
  });
  expect(result.initialFonts).toBeGreaterThan(0); expect(result.remainingFonts).toBe(0);
  expect(result.initialFilters).toBeGreaterThan(0); expect(result.remainingFilters).toBe(0);
  expect(result.elapsed).toBeGreaterThanOrEqual(450); expect(result.elapsed).toBeLessThan(3000);
  expect(result.stats.workers).toBe(0); expect(result.stats.urls).toBe(0); expect(result.stats.canvases).toEqual([]);
});
