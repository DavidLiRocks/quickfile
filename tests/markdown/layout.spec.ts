import { expect, test, type Page } from '@playwright/test';

const settle = (page: Page) => page.evaluate(() => window.markdownFixture.settled());
const scroll = async (page: Page, pane: 'source' | 'preview', top: number) => {
  await page.locator(`.qf-md-${pane}`).evaluate((node, y) => {
    node.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true })); node.scrollTop = y;
  }, top); await settle(page);
};
const tops = (page: Page) => page.evaluate(() => ({ source: document.querySelector('.qf-md-source')!.scrollTop, preview: document.querySelector('.qf-md-preview')!.scrollTop }));
const headingOffset = (page: Page, index: number) => page.evaluate(i => {
  const h = window.markdownFixture.headings()[i]!;
  return document.getElementById(h.id)!.getBoundingClientRect().top - document.querySelector('.qf-md-preview')!.getBoundingClientRect().top;
}, index);
test.beforeEach(async ({ page }) => {
  await page.goto('/tests/markdown/fixture.html');
  await page.waitForFunction(() => window.markdownFixture?.ready); await settle(page);
});

test('real worker renders syntax, virtual line numbers, distinct repeats, horizontal source and accessible split', async ({ page }) => {
  expect(await page.locator('.qf-md-source pre').getAttribute('contenteditable')).toBeNull();
  expect(await page.locator('.qf-md-source pre').evaluate(n => getComputedStyle(n).whiteSpace)).toBe('pre');
  expect(await page.locator('.qf-md-source').evaluate(n => n.scrollWidth > n.clientWidth)).toBe(true);
  expect(await page.locator('.qf-md-gutter span').count()).toBeLessThan(60);
  expect(await page.locator('.qf-md-preview-content table').count()).toBe(1);
  expect(await page.locator('.qf-md-preview-content input[disabled]').count()).toBe(2);
  expect(await page.locator('.qf-md-diagram').count()).toBe(1);
  expect(await page.evaluate(() => new Set(window.markdownFixture.headings().map(h => h.id)).size)).toBe(5);
  expect((await page.evaluate(() => window.markdownFixture.stats())).reads).toBeGreaterThan(0);
  await page.getByRole('separator').focus(); await page.keyboard.press('ArrowRight'); await settle(page);
  const state = await page.evaluate(() => window.markdownFixture.capture());
  expect(state.kind === 'markdown' && state.splitRatio).toBeCloseTo(0.52, 2);
  await page.setViewportSize({ width: 800, height: 560 }); await settle(page);
  expect(await page.locator('.qf-md-source').evaluate(n => n.clientWidth)).toBeGreaterThanOrEqual(250);
  expect(await page.locator('.qf-md-preview').evaluate(n => n.clientWidth)).toBeGreaterThanOrEqual(250);
});

test('both panes align actual heading blocks and input immediately takes over without a feedback loop', async ({ page }) => {
  const line = await page.evaluate(() => window.markdownFixture.headings()[2]!.line);
  await scroll(page, 'source', line * 20);
  expect(Math.abs(await headingOffset(page, 2))).toBeLessThanOrEqual(2);
  const y = await page.evaluate(() => {
    const id = window.markdownFixture.headings()[3]!.id;
    return document.getElementById(id)!.getBoundingClientRect().top - document.querySelector('.qf-md-preview-content')!.getBoundingClientRect().top;
  });
  await scroll(page, 'preview', y);
  const h = await page.evaluate(() => window.markdownFixture.headings()[3]!);
  expect(Math.abs((await tops(page)).source - h.line * 20)).toBeLessThanOrEqual(2);
  const before = await tops(page); const views = (await page.evaluate(() => window.markdownFixture.stats())).views;
  await settle(page); expect(await tops(page)).toEqual(before);
  expect((await page.evaluate(() => window.markdownFixture.stats())).views).toBeLessThanOrEqual(views + 1);
  // Real wheel input, immediately after a JS follow write, still takes ownership.
  await page.locator('.qf-md-source').hover(); await page.mouse.wheel(0, 140); await settle(page);
  const state = await page.evaluate(() => window.markdownFixture.capture());
  expect(state.kind === 'markdown' && state.driver).toBe('source'); expect((await tops(page)).source).toBeGreaterThan(before.source);
});

test('disabled panes move independently, latest input drives re-enable, and outline/fragment navigation moves both', async ({ page }) => {
  await page.evaluate(() => window.markdownFixture.sync(false));
  await scroll(page, 'source', 260); await scroll(page, 'preview', 1400);
  expect(await tops(page)).toEqual({ source: 260, preview: 1400 });
  await page.evaluate(() => window.markdownFixture.sync(true)); await settle(page);
  expect((await tops(page)).preview).toBe(1400); expect((await tops(page)).source).not.toBe(260);
  await page.evaluate(() => window.markdownFixture.sync(false));
  await page.evaluate(() => window.markdownFixture.navigate(3)); await settle(page);
  expect(Math.abs(await headingOffset(page, 3))).toBeLessThanOrEqual(2);
  const h = await page.evaluate(() => window.markdownFixture.headings()[3]!);
  expect(Math.abs((await tops(page)).source - h.line * 20)).toBeLessThanOrEqual(1);
  expect((await page.evaluate(() => window.markdownFixture.capture())).kind).toBe('markdown');
  await page.evaluate(() => window.markdownFixture.navigate(0));
  await page.getByRole('link', { name: 'Second repeat' }).click(); await settle(page);
  expect(Math.abs(await headingOffset(page, 3))).toBeLessThanOrEqual(2);
  const state = await page.evaluate(() => window.markdownFixture.capture()); expect(state.kind === 'markdown' && state.syncEnabled).toBe(false);
});

test('late tall image and divider/window reflow preserve the preview driver anchor', async ({ page }) => {
  await page.evaluate(() => window.markdownFixture.navigate(2));
  await page.locator('.qf-md-preview').dispatchEvent('pointerdown'); await settle(page);
  const before = await headingOffset(page, 2);
  const old = await tops(page);
  await page.evaluate(() => window.markdownFixture.releaseImages());
  await expect.poll(() => page.locator('.qf-md-preview img').evaluate(n => (n as HTMLImageElement).naturalHeight)).toBe(1600);
  await settle(page);
  expect(Math.abs((await headingOffset(page, 2)) - before)).toBeLessThanOrEqual(2);
  expect((await tops(page)).preview).toBeGreaterThan(old.preview + 1000);
  await page.setViewportSize({ width: 1000, height: 700 }); await settle(page);
  expect(Math.abs((await headingOffset(page, 2)) - before)).toBeLessThanOrEqual(2);
  const divider = await page.getByRole('separator').boundingBox();
  await page.mouse.move(divider!.x + 4, divider!.y + 50); await page.mouse.down(); await page.mouse.move(divider!.x - 100, divider!.y + 50, { steps: 4 }); await page.mouse.up(); await settle(page);
  expect(Math.abs((await headingOffset(page, 2)) - before)).toBeLessThanOrEqual(2);
});

test('capture/restore supports repeated Host restoration, independent positions and horizontal offsets', async ({ page }) => {
  await page.evaluate(() => window.markdownFixture.sync(false));
  await scroll(page, 'source', 350); await scroll(page, 'preview', 1700);
  await page.locator('.qf-md-source').evaluate(n => { n.scrollLeft = 300; }); await settle(page);
  const state = await page.evaluate(() => window.markdownFixture.capture());
  const before = await tops(page);
  await page.evaluate(() => window.markdownFixture.navigate(3));
  await page.evaluate(saved => window.markdownFixture.restore(saved), state); await settle(page);
  expect(await tops(page)).toEqual(before);
  expect(await page.locator('.qf-md-source').evaluate(n => n.scrollLeft)).toBe(300);
  await page.evaluate(saved => window.markdownFixture.restore(saved), state); await settle(page);
  expect(await tops(page)).toEqual(before);
});

test('mixed real code/table/tall-image block geometry maps both ways within 32 CSS px', async ({ page }) => {
  await page.evaluate(() => window.markdownFixture.releaseImages());
  await expect.poll(() => page.locator('.qf-md-preview img').evaluate(n => (n as HTMLImageElement).naturalHeight)).toBe(1600); await settle(page);
  const samples = await page.evaluate(() => {
    const source = document.querySelector('.qf-md-source pre')!.textContent!.split('\n');
    const contentTop = document.querySelector('.qf-md-preview-content')!.getBoundingClientRect().top;
    const image = document.querySelector('.qf-md-preview img')!.closest('p')!;
    const code = Array.from(document.querySelectorAll('.qf-md-preview pre')).find(n => n.textContent!.includes('const long_0'))!;
    const table = document.querySelector('.qf-md-preview table')!;
    const data = [
      { node: image, start: source.findIndex(s => s.startsWith('![Tall')), lines: 1 },
      { node: code, start: source.indexOf('```typescript'), lines: 22 },
      { node: table, start: source.indexOf('| name | result |'), lines: 3 },
    ];
    return data.map(({ node, start, lines }) => ({ source: (start + lines / 2) * 20, preview: node.getBoundingClientRect().top - contentTop + node.getBoundingClientRect().height / 2 }));
  });
  for (const sample of samples) {
    await scroll(page, 'source', sample.source);
    expect(Math.abs((await tops(page)).preview - sample.preview)).toBeLessThanOrEqual(32);
    await scroll(page, 'preview', sample.preview);
    expect(Math.abs((await tops(page)).source - sample.source)).toBeLessThanOrEqual(32);
  }
});

test('disabled synchronization preserves each pane across delayed image layout', async ({ page }) => {
  await page.evaluate(() => window.markdownFixture.sync(false));
  await page.evaluate(() => window.markdownFixture.navigate(2));
  await scroll(page, 'source', 350);
  await page.locator('.qf-md-preview').dispatchEvent('pointerdown'); await settle(page);
  const before = await headingOffset(page, 2);
  await page.evaluate(() => window.markdownFixture.releaseImages());
  await expect.poll(() => page.locator('.qf-md-preview img').evaluate(n => (n as HTMLImageElement).naturalHeight)).toBe(1600); await settle(page);
  expect((await tops(page)).source).toBe(350);
  expect(Math.abs((await headingOffset(page, 2)) - before)).toBeLessThanOrEqual(2);
});

test('dispose is idempotent and releases resources returned after cancellation', async ({ page }) => {
  await page.evaluate(() => window.markdownFixture.sync(false));
  await scroll(page, 'source', 350); await scroll(page, 'preview', 1700);
  const saved = await page.evaluate(() => window.markdownFixture.capture());
  await page.evaluate(async () => { await window.markdownFixture.dispose(); await window.markdownFixture.dispose(); window.markdownFixture.releaseImages(); });
  await expect.poll(async () => (await page.evaluate(() => window.markdownFixture.stats())).releases).toBe(1);
  expect(await page.locator('.qf-md').count()).toBe(0);
  expect(await page.evaluate(() => window.markdownFixture.capture())).toEqual(saved);
  expect(await page.evaluate(() => window.markdownFixture.disposalAudit())).toEqual({ retained: [], blocks: 0, headings: 0, decoded: 0 });
});

test('sanitizer diagnostic nodes are cleared after both successful and failed synchronous sanitization', async ({ page }) => {
  expect(await page.evaluate(() => window.markdownFixture.sanitizerAudit(false))).toEqual({ failed: false, activeAttribute: false, removed: 0 });
  expect(await page.evaluate(() => window.markdownFixture.sanitizerAudit(true))).toEqual({ failed: true, activeAttribute: false, removed: 0 });
});

test('synchronous callbacks can dispose during mount without reading released fields or publishing later events', async ({ page }) => {
  for (const phase of ['heading', 'diagnostic', 'outline'] as const) {
    expect(await page.evaluate(phase => window.markdownFixture.reentrantDisposalAudit(phase), phase)).toEqual({
      failure: phase === 'outline' ? undefined : 'AbortError', published: phase === 'heading' ? [] : [phase], roots: 0, outline: 0, capture: 'markdown',
    });
  }
});

test('malicious HTML/Markdown never requests raw URLs or executes author script', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => { if (request.url().includes('evil.test')) requests.push(request.url()); });
  await page.goto('/tests/markdown/fixture.html?security');
  await page.waitForFunction(() => window.markdownFixture?.ready); await settle(page);
  expect(requests).toEqual([]);
  expect(await page.evaluate(() => (window as Window & { __markdownPwned?: boolean }).__markdownPwned)).toBeUndefined();
  expect(await page.locator('.qf-md-preview script,.qf-md-preview iframe,.qf-md-preview svg,.qf-md-preview [src],.qf-md-preview [href],.qf-md-preview [style]').count()).toBe(0);
  expect(await page.evaluate(() => window.markdownFixture.headings().map(h => h.label))).toEqual(['Safe']);
});

test('embedded PNG reaches the trusted validator and only its Blob lease enters the DOM', async ({ page }) => {
  const remote: string[] = [];
  page.on('request', request => { if (request.url().includes('evil.test')) remote.push(request.url()); });
  await page.goto('/tests/markdown/fixture.html?embedded');
  await page.waitForFunction(() => window.markdownFixture?.ready); await settle(page);
  const stats = await page.evaluate(() => window.markdownFixture.stats());
  expect(stats.imageReferences).toHaveLength(2);
  expect(stats.imageReferences[0]).toMatch(/^data:image\/png;base64,/);
  expect(stats.imageReferences[1]).toMatch(/^data:image\/svg\+xml,/);
  expect(await page.getByAltText('embedded').evaluate(n => ({ src: (n as HTMLImageElement).src.startsWith('blob:'), width: (n as HTMLImageElement).naturalWidth }))).toEqual({ src: true, width: 1 });
  expect(await page.locator('img[src]').count()).toBe(1);
  expect(remote).toEqual([]);
});

test('Markdown SVG data syntax reaches trusted cleaning and only sanitized Blob images mount', async ({ page }) => {
  const remote: string[] = [];
  page.on('request', request => { if (request.url().includes('evil.test')) remote.push(request.url()); });
  await page.goto('/tests/markdown/fixture.html?markdown-svg');
  await page.waitForFunction(() => window.markdownFixture?.ready); await settle(page);
  const stats = await page.evaluate(() => window.markdownFixture.stats());
  expect(stats.imageReferences).toHaveLength(3);
  expect(stats.imageReferences[0]).toMatch(/^data:image\/svg\+xml;base64,/);
  expect(stats.imageReferences[1]).toMatch(/^data:image\/svg\+xml,/);
  for (const alt of ['embedded SVG', 'encoded SVG', 'sanitized SVG']) {
    const image = page.getByAltText(alt);
    expect(await image.evaluate(n => ({ blob: (n as HTMLImageElement).src.startsWith('blob:'), width: (n as HTMLImageElement).naturalWidth, height: (n as HTMLImageElement).naturalHeight }))).toEqual({ blob: true, width: 2, height: 3 });
    const cleaned = await image.evaluate(async n => (await fetch((n as HTMLImageElement).src)).text());
    expect(cleaned).toBe('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"/>');
  }
  expect(await page.locator('.qf-md-preview svg,.qf-md-preview script,.qf-md-preview [src^="data:"],.qf-md-preview [href]').count()).toBe(0);
  expect(remote).toEqual([]);
  expect(await page.evaluate(() => (window as Window & { __markdownPwned?: boolean }).__markdownPwned)).toBeUndefined();
});

for (const syncEnabled of [true, false]) {
  for (const kind of ['diagram', 'image'] as const) {
    test(`natural ${kind} shrink preserves the pre-clamp preview anchor with sync ${syncEnabled ? 'on' : 'off'}`, async ({ page }) => {
      if (kind === 'image') {
        await page.evaluate(() => window.markdownFixture.releaseImages());
        await expect.poll(() => page.locator('.qf-md-preview img').evaluate(n => (n as HTMLImageElement).naturalHeight)).toBe(1600);
      }
      await page.locator(kind === 'diagram' ? '.qf-md-diagram' : '.qf-md-preview img').evaluate(n => { n.style.height = '12000px'; n.style.minHeight = '0'; });
      await settle(page);
      await page.evaluate(enabled => window.markdownFixture.sync(enabled), syncEnabled);
      await page.evaluate(() => window.markdownFixture.navigate(4));
      await page.locator('.qf-md-preview').dispatchEvent('pointerdown'); await settle(page);
      const before = { offset: await headingOffset(page, 4), state: await page.evaluate(() => window.markdownFixture.capture()), tops: await tops(page) };
      // No layout notification or M3 before-change hook. Only natural observation.
      await page.locator(kind === 'diagram' ? '.qf-md-diagram' : '.qf-md-preview img').evaluate(n => { n.style.height = '120px'; });
      await settle(page);
      expect(Math.abs((await headingOffset(page, 4)) - before.offset)).toBeLessThanOrEqual(2);
      const state = await page.evaluate(() => window.markdownFixture.capture());
      expect(state.kind === 'markdown' && state.preview.id).toBe(before.state.kind === 'markdown' && before.state.preview.id);
      expect((await tops(page)).source).toBe(before.tops.source);
      expect((await tops(page)).preview).toBeLessThan(before.tops.preview - 10_000);
    });
  }
  test(`natural image load shrink retains the preview anchor with sync ${syncEnabled ? 'on' : 'off'}`, async ({ page }) => {
    await page.evaluate(() => window.markdownFixture.releaseImages());
    await expect.poll(() => page.locator('.qf-md-preview img').evaluate(n => (n as HTMLImageElement).naturalHeight)).toBe(1600);
    const replaceImage = async (height: number) => {
      await page.locator('.qf-md-preview img').evaluate((element, h) => {
        const image = element as HTMLImageElement;
        const previous = image.dataset.fixtureBlob;
        const url = URL.createObjectURL(new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="360" height="${h}"><rect width="360" height="${h}" fill="#8ac"/></svg>`], { type: 'image/svg+xml' }));
        image.src = url; image.dataset.fixtureBlob = url;
        if (previous) URL.revokeObjectURL(previous);
      }, height);
      await expect.poll(() => page.locator('.qf-md-preview img').evaluate(n => (n as HTMLImageElement).naturalHeight)).toBe(height); await settle(page);
    };
    await replaceImage(12_000);
    await page.evaluate(enabled => window.markdownFixture.sync(enabled), syncEnabled);
    await page.evaluate(() => window.markdownFixture.navigate(4));
    await page.locator('.qf-md-preview').dispatchEvent('pointerdown'); await settle(page);
    const before = await headingOffset(page, 4); const sourceBefore = (await tops(page)).source;
    await replaceImage(120);
    expect(Math.abs((await headingOffset(page, 4)) - before)).toBeLessThanOrEqual(2);
    expect((await tops(page)).source).toBe(sourceBefore);
  });
}

test('capacity guard refuses pathological inline layout before DOM and allows an ordinary document immediately after', async ({ page }) => {
  await page.goto('/tests/markdown/capacity-fixture.html'); await page.waitForFunction(() => window.markdownCapacityFixture?.ready);
  await page.evaluate(() => window.markdownCapacityFixture.start('bytes'));
  await page.waitForFunction(() => window.markdownCapacityFixture.stats().phase === 'error');
  const guarded = await page.evaluate(() => window.markdownCapacityFixture.stats());
  await test.info().attach('pathological-inline-result.json', { body: JSON.stringify(guarded), contentType: 'application/json' });
  expect(guarded.error).toBe('MARKDOWN_LAYOUT_LIMIT');
  expect(await page.locator('.qf-md').count()).toBe(0);
  await page.getByRole('button', { name: '切换到短文' }).click();
  await page.waitForFunction(() => window.markdownCapacityFixture.stats().phase === 'ready');
  expect(await page.locator('.qf-md-source').evaluate(n => n.scrollWidth > n.clientWidth)).toBe(true);
  await page.getByRole('button', { name: '关闭当前任务' }).click();
  expect(await page.locator('.qf-md').count()).toBe(0);
});

test('exact capacities retain full source and bounded paragraph layout remains cancellable', async ({ page }) => {
  await page.goto('/tests/markdown/capacity-fixture.html'); await page.waitForFunction(() => window.markdownCapacityFixture?.ready);
  await page.evaluate(() => window.markdownCapacityFixture.start('lines'));
  await page.waitForFunction(() => window.markdownCapacityFixture.stats().phase === 'ready');
  await test.info().attach('exact-lines-result.json', { body: JSON.stringify(await page.evaluate(() => window.markdownCapacityFixture.stats())), contentType: 'application/json' });
  expect(await page.locator('.qf-md-source pre').evaluate(n => n.textContent!.split('\n').length)).toBe(50_000);
  await page.evaluate(() => window.markdownCapacityFixture.start('bounded'));
  await page.waitForFunction(() => window.markdownCapacityFixture.stats().phase === 'ready');
  expect(await page.locator('.qf-md-source pre').evaluate(n => new TextEncoder().encode(n.textContent!).length)).toBe(5 * 1024 * 1024);
  expect((await page.evaluate(() => window.markdownCapacityFixture.stats())).ticks).toBeGreaterThan(0);
  await test.info().attach('exact-bounded-bytes-result.json', { body: JSON.stringify(await page.evaluate(() => window.markdownCapacityFixture.stats())), contentType: 'application/json' });
  await page.getByRole('button', { name: '关闭当前任务' }).click();
  expect(await page.locator('.qf-md').count()).toBe(0);
  await page.evaluate(() => {
    // Dispatch the normal control click at the first yielded mount opportunity;
    // Playwright's stability waits may otherwise let a fast mount finish first.
    const timer = setInterval(() => {
      if (window.markdownCapacityFixture.stats().phase === 'mount') {
        clearInterval(timer); document.querySelector<HTMLButtonElement>('#other')!.click();
      }
    }, 1);
    window.markdownCapacityFixture.start('bounded');
  });
  await page.waitForFunction(() => window.markdownCapacityFixture.stats().phase === 'ready' && document.querySelector('.qf-md-source pre')?.textContent?.startsWith('# Ordinary document'));
  expect(await page.locator('.qf-md').count()).toBe(1);
  expect((await page.evaluate(() => window.markdownCapacityFixture.stats())).interruptions).toContain('mount');
  await page.evaluate(() => window.markdownCapacityFixture.start('code'));
  await page.waitForFunction(() => window.markdownCapacityFixture.stats().phase === 'ready');
  expect(await page.locator('.qf-md-source pre').evaluate(n => n.textContent!.includes('x'.repeat(131_072)))).toBe(true);
  expect(await page.locator('.qf-md-preview pre').evaluate(n => n.scrollWidth > n.clientWidth)).toBe(true);
});

test('new input immediately after shrink takes over without restoring an obsolete anchor', async ({ page }) => {
  await page.locator('.qf-md-diagram').evaluate(n => { n.style.height = '12000px'; }); await settle(page);
  await page.evaluate(() => window.markdownFixture.navigate(4));
  await page.locator('.qf-md-preview').dispatchEvent('pointerdown'); await settle(page);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('.qf-md-diagram')!.style.height = '120px';
    const preview = document.querySelector<HTMLElement>('.qf-md-preview')!;
    preview.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true }));
    preview.scrollTop = 1000;
  });
  await settle(page);
  expect((await tops(page)).preview).toBe(1000);
  const state = await page.evaluate(() => window.markdownFixture.capture()); expect(state.kind === 'markdown' && state.driver).toBe('preview');
  const stable = await tops(page); await settle(page); expect(await tops(page)).toEqual(stable);
});

for (const latestPane of ['preview', 'source'] as const) {
test(`real Host switches retain independent preview gaps before images load, latest input ${latestPane}`, async ({ page }) => {
  await page.goto('/tests/markdown/host-fixture.html');
  await page.waitForFunction(() => window.markdownHostFixture?.ready);
  await page.evaluate(() => window.markdownHostFixture.activate('A'));
  await page.evaluate(() => window.markdownHostFixture.releaseImage());
  await expect.poll(() => page.locator('.qf-md-preview img').evaluate(n => (n as HTMLImageElement).naturalHeight)).toBe(1600);
  await page.evaluate(() => window.markdownHostFixture.settled());
  await page.evaluate(() => window.markdownHostFixture.sync(false));
  await page.evaluate(() => window.markdownHostFixture.scroll('source', 900));
  // Anchor in a real inter-paragraph gap even when font metrics or spacing change.
  const gap = await page.locator('.qf-md-preview').evaluate(node => {
    const paragraphs = node.querySelectorAll('p');
    const end = paragraphs[33].getBoundingClientRect().bottom;
    const start = paragraphs[34].getBoundingClientRect().top;
    return node.scrollTop + (end + start) / 2 - node.getBoundingClientRect().top;
  });
  await page.evaluate(y => window.markdownHostFixture.scroll('preview', y), gap);
  // An independent DOM oracle records the two actual paragraph edges surrounding
  // the viewport top, rather than trusting capture's own map/ratio calculations.
  const before = await page.locator('.qf-md-preview').evaluate(node => {
    const top = node.getBoundingClientRect().top;
    const paragraphs = Array.from(node.querySelectorAll('p'));
    const next = paragraphs.find(p => p.getBoundingClientRect().top >= top)!;
    const previous = paragraphs[paragraphs.indexOf(next) - 1]!;
    return { preview: node.scrollTop, next: next.textContent, nextOffset: next.getBoundingClientRect().top - top,
      previousOffset: previous.getBoundingClientRect().bottom - top, previous: previous.textContent };
  });
  expect(before.previousOffset).toBeLessThan(0); expect(before.nextOffset).toBeGreaterThan(0);
  if (latestPane === 'source') {
    const original = await page.locator('.qf-md-source pre').textContent();
    await page.locator('.qf-md-source').click(); await page.keyboard.press('x');
    expect(await page.locator('.qf-md-source pre').textContent()).toBe(original);
    await page.evaluate(() => window.markdownHostFixture.settled());
  }
  const saved = await page.evaluate(() => window.markdownHostFixture.capture());
  await page.evaluate(() => window.markdownHostFixture.activate('B'));
  await page.evaluate(() => window.markdownHostFixture.scroll('source', 1800));
  await page.evaluate(() => window.markdownHostFixture.activate('A'));
  for (const imageLoaded of [false, true]) {
    if (imageLoaded) {
      await page.evaluate(() => window.markdownHostFixture.releaseImage());
      await expect.poll(() => page.locator('.qf-md-preview img').evaluate(n => (n as HTMLImageElement).naturalHeight)).toBe(1600);
      await page.evaluate(() => window.markdownHostFixture.settled());
    }
    const after = await page.locator('.qf-md-preview').evaluate((node, text) => {
      const next = Array.from(node.querySelectorAll('p')).find(p => p.textContent === text)!;
      return { preview: node.scrollTop, nextOffset: next.getBoundingClientRect().top - node.getBoundingClientRect().top };
    }, before.next);
    expect(Math.abs(after.preview - before.preview)).toBeLessThanOrEqual(2);
    expect(Math.abs(after.nextOffset - before.nextOffset)).toBeLessThanOrEqual(2);
    expect(await page.locator('.qf-md-source').evaluate(n => n.scrollTop)).toBe(900);
    const restored = await page.evaluate(() => window.markdownHostFixture.capture());
    expect(restored?.kind === 'markdown' && restored.syncEnabled).toBe(false);
    expect(restored?.kind === 'markdown' && restored.driver).toBe(saved?.kind === 'markdown' && saved.driver);
  }
  await page.evaluate(() => window.markdownHostFixture.dispose());
});
}

for (const sync of [true, false]) test(`real Host EOF outline target survives source clamping and diagram reflow with sync ${sync}`, async ({ page }) => {
  await page.goto('/tests/markdown/navigation-host-fixture.html');
  await page.waitForFunction(() => window.markdownNavigationHostFixture?.ready);
  await page.evaluate(enabled => window.markdownNavigationHostFixture.sync(enabled), sync);
  // The only navigation action is a real outline button click, routed by Host.
  await page.getByRole('button', { name: 'sequence', exact: true }).click();
  await expect(page.locator('.qf-md-diagram').last()).toHaveAttribute('data-diagram-state', 'ready');
  await page.evaluate(() => window.markdownNavigationHostFixture.settled());
  const visible = () => page.locator('.qf-md-diagram').last().evaluate(node => {
    const pane = node.closest('.qf-md-preview')!.getBoundingClientRect(), rect = node.getBoundingClientRect();
    return rect.bottom > pane.top && rect.top < pane.bottom;
  });
  expect(await visible()).toBe(true);
  expect(await page.locator('.qf-md-diagram').last().locator('img').evaluate(n => (n as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const target = await page.locator('.qf-md-diagram').last().getAttribute('data-qf-diagram');
  expect(await page.evaluate(() => window.markdownNavigationHostFixture.priorities())).toContain(target);
  const source = await page.locator('.qf-md-source').evaluate(n => ({ top: n.scrollTop, max: n.scrollHeight - n.clientHeight }));
  expect(source.top).toBe(source.max);
  await page.evaluate(() => window.markdownNavigationHostFixture.reflow(1800));
  await page.evaluate(() => window.markdownNavigationHostFixture.settled());
  expect(await visible()).toBe(true);
  // Reading input cancels logical navigation. A later reflow must not steal it.
  await page.locator('.qf-md-preview').evaluate(node => {
    node.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); node.scrollTop = 0;
  });
  await page.evaluate(() => window.markdownNavigationHostFixture.settled());
  await page.evaluate(() => window.markdownNavigationHostFixture.reflow(2000));
  await page.evaluate(() => window.markdownNavigationHostFixture.settled());
  expect((await tops(page)).preview).toBe(0);
  expect(await visible()).toBe(false);
  await page.evaluate(() => window.markdownNavigationHostFixture.dispose());
});

test('layout samples source visibility per pass while retaining every visible block edge', async ({ page }) => {
  const audit = (count: number) => page.evaluate(n => window.markdownFixture.geometryAudit(n), count);
  const short = await audit(2), long = await audit(48);
  expect(long.hidden.lines).toBe(0);
  expect(long.visible.lines).toEqual(expect.arrayContaining([0, 1, 2, 3, 188, 189, 190, 191]));
  expect(long.hidden.reads).toBe(short.hidden.reads);
  expect(long.visible.reads).toBe(short.visible.reads);
});

test('ordinary Markdown staging yields every 600 nodes and respects frame and cancellation boundaries', async ({ page }) => {
  const audit = (inert: boolean, cancel = false) => page.evaluate(([hidden, stop]) => window.markdownFixture.batchAudit(hidden, stop), [inert, cancel] as const);
  // Only the first and third small batches have frame budget. The last block
  // consumes a full batch even though the clock has not advanced again.
  expect(await audit(true)).toEqual({ yields: [[300, true], [600, false], [900, true], [1200, false]], published: true, aborted: false, unsafe: false });
  expect(await audit(false)).toEqual({ yields: [[300, false], [600, false], [900, false], [1200, false]], published: true, aborted: false, unsafe: false });
  expect(await audit(true, true)).toEqual({ yields: [[300, true]], published: false, aborted: true, remaining: 0 });
});

test('dense windows retain global references, block boundaries and search ranges after reflow', async ({ page }) => {
  await page.goto('/tests/markdown/fixture.html?dense');
  await page.waitForFunction(() => window.markdownFixture?.ready);
  const article = page.locator('.qf-md-preview-content');
  const headings = await page.evaluate(() => window.markdownFixture.headings());
  expect(headings.map(h => h.label)).toEqual(['Repeat', 'Repeat']);
  expect(headings[0].id).not.toBe(headings[1].id);
  await expect(article.locator('blockquote ol > li')).toHaveCount(2);
  await expect(article.locator('blockquote ol ul li')).toHaveText('nested');
  await expect(article.locator('.qf-md-table-scroll table td.qf-md-align-right .katex')).toHaveCount(1);
  expect(await article.locator('pre code').textContent()).toBe('# Repeat\n   preserve\n');
  await expect(article.locator('.qf-md-math-display .katex')).toHaveCount(1);
  await article.getByRole('link', { name: 'jump' }).click();
  await settle(page);
  expect(Math.abs(await headingOffset(page, 1))).toBeLessThanOrEqual(2);
  await page.evaluate(() => window.markdownFixture.releaseImages());
  await expect(article.locator('img')).toHaveAttribute('src', /^blob:/);
  await page.setViewportSize({ width: 800, height: 560 });
  await settle(page);
  expect(Math.abs(await headingOffset(page, 1))).toBeLessThanOrEqual(2);
  const result = await page.evaluate(async () => {
    const fixture = window.markdownFixture, target = fixture.search()!;
    const found = await target.search({ text: 'one bold run', caseSensitive: true, requestId: 'dense' });
    const hits = [];
    for (const index of [0, 2401, 4899, 0]) {
      const nav = await target.navigate(found, index);
      await fixture.settled();
      const active = [...document.querySelectorAll('p strong')].some(node => {
        const rect = node.getBoundingClientRect();
        return rect.top > 40 && rect.bottom < innerHeight && node.textContent === 'bold';
      });
      hits.push(nav.accepted && active && !!document.querySelector('[data-qf-search-overlay] span'));
    }
    await fixture.dispose();
    return { hits, count: found.matches.length, truncated: found.truncated, stale: await target.navigate(found, 0),
      retained: fixture.disposalAudit().retained, releases: fixture.stats().releases };
  });
  expect(result).toEqual({ hits: [true, true, true, true], count: 4900, truncated: false,
    stale: { accepted: false, reason: 'STALE_RESULT' }, retained: [], releases: 1 });
});

test('switching revisions during a dense mount discards the unfinished window', async ({ page }) => {
  await page.goto('/tests/markdown/capacity-fixture.html');
  await page.waitForFunction(() => window.markdownCapacityFixture?.ready);
  await page.evaluate(() => window.markdownCapacityFixture.start('dense'));
  await page.waitForFunction(() => window.markdownCapacityFixture.stats().phase === 'mount' &&
    !!document.querySelector('.qf-md-preview-content strong'));
  await page.evaluate(() => window.markdownCapacityFixture.start('plain'));
  await page.evaluate(() => window.markdownCapacityFixture.done());
  expect((await page.evaluate(() => window.markdownCapacityFixture.stats())).interruptions).toContain('mount');
  await expect(page.locator('.qf-md-preview-content')).toHaveCount(1);
  await expect(page.locator('.qf-md-preview h1')).toHaveText('Ordinary document');
  await expect(page.locator('.qf-md-preview strong')).toHaveCount(0);
});
