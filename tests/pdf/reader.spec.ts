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
  expect(await page.evaluate(() => window.getSelection()?.toString())).toContain('QuickFile');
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
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect.poll(async () => (await page.evaluate(() => window.pdfTest.stats())).view?.page).toBe(9);
  await page.getByRole('button', { name: 'Previous page' }).click();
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
test('native bookmarks, internal links and trusted external intent ignore active document actions', async ({ page }) => {
  await ready(page);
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
  await page.getByRole('link', { name: 'Go to page 150' }).focus(); await page.keyboard.press('Enter');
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
