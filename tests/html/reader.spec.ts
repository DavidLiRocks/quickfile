import { test, expect, type Page } from '@playwright/test';
import type { ViewState } from '../../src/domain/document';
import type { OutlineItem } from '../../src/domain/outline';
const call = <T>(page: Page, method: string, ...args: unknown[]) => page.evaluate(({ method, args }) => {
  const api = (window as unknown as { htmlTest: Record<string, (...args: unknown[]) => unknown> }).htmlTest;
  return api[method](...args);
}, { method, args }) as Promise<T>;
test.beforeEach(async ({ page }) => { await page.goto('/tests/html/fixture.html'); await page.waitForFunction(() => 'htmlTest' in window); });

test('loads rewritten local CSS, child paths, SVG and font in opaque isolation without document requests', async ({ page }) => {
  const requests: string[] = []; page.on('request', request => { if (/blocked\.invalid|canary/.test(request.url())) requests.push(request.url()); });
  await call(page, 'open'); const frame = page.frameLocator('#host iframe');
  await expect(frame.locator('body')).toHaveCSS('background-color', 'rgb(232, 242, 250)');
  await expect(frame.locator('#local-image')).toHaveJSProperty('naturalWidth', 80);
  const actual = page.frames()[1];
  await expect.poll(() => actual.evaluate(async () => (await document.fonts.load('16px HTMLFixtureFont')).length)).toBe(1);
  expect(await actual.evaluate(() => { try { void parent.document.body; return false; } catch { return true; } })).toBe(true);
  expect(await actual.evaluate(() => self.origin)).toBe('null');
  expect(await actual.evaluate(async () => {
    let network = false, navigation = false;
    try { await fetch('https://blocked.invalid/canary'); } catch { network = true; }
    try { top!.location.href = 'https://blocked.invalid/canary-navigation'; } catch { navigation = true; }
    const popup = window.open('https://blocked.invalid/canary-popup') === null;
    return { network, navigation, popup, ipc: '__TAURI_INTERNALS__' in window || '__TAURI__' in window };
  })).toEqual({ network: true, navigation: true, popup: true, ipc: false });
  expect(await frame.locator('body').getAttribute('data-pwn')).toBeNull();
  expect(await frame.locator('script:not([nonce]),iframe,form,base,meta[http-equiv="refresh"]').count()).toBe(0);
  await expect(frame.locator('button')).toBeDisabled(); expect(await frame.locator('.mermaid svg').count()).toBe(0);
  const calls = await page.evaluate(() => (window as any).htmlTest.calls);
  expect(calls).toContainEqual({ reference: '../../image.svg', base: 'styles/sub/child.css' });
  expect(calls).toContainEqual({ reference: '../../font.ttf', base: 'styles/sub/child.css' });
  expect(requests).toEqual([]);
  expect(await page.locator('#host iframe').getAttribute('sandbox')).toBe('allow-scripts');
  const srcdoc = await page.locator('#host iframe').getAttribute('srcdoc');
  expect(srcdoc).not.toContain('private-read-token'); expect(srcdoc).not.toContain('https://example.com'); expect(srcdoc).not.toContain('sub/next.html');
});

test('navigates duplicate and missing anchors and sends registered link intents only after clicks', async ({ page }) => {
  await call(page, 'open'); const outline = await call<OutlineItem[]>(page, 'outline');
  expect(outline[0].children).toHaveLength(2); const frame = page.frameLocator('#host iframe');
  await frame.locator('#last-link').click();
  await expect.poll(async () => (await call<Extract<ViewState, { kind: 'html' }>>(page, 'capture')).anchor.id).toBe(outline[0].children[1].id);
  await call(page, 'navigate', outline[0].id);
  await frame.locator('#fragment').click();
  await expect.poll(async () => (await call<Extract<ViewState, { kind: 'html' }>>(page, 'capture')).anchor.id).toBe(outline[0].id);
  await frame.locator('#missing').click();
  await expect.poll(() => page.evaluate(() => (window as any).htmlTest.events.some((e: any) => e.error?.code === 'ANCHOR_MISSING'))).toBe(true);
  expect(await page.evaluate(() => (window as any).htmlTest.activations)).toEqual([]);
  await frame.locator('#external').click();
  await expect.poll(() => page.evaluate(() => (window as any).htmlTest.activations)).toEqual(['command:https://example.com/read']);
  await frame.locator('#local').click();
  await expect.poll(() => page.evaluate(() => (window as any).htmlTest.activations.length)).toBe(2);
});

test('completes hidden staging, restores repeatedly, preserves a failed reload and then restores a replacement', async ({ page }) => {
  await call(page, 'open', 'sample', true);
  const outline = await call<OutlineItem[]>(page, 'outline');
  await call(page, 'navigate', outline[0].children[0].id);
  const saved = await call<Extract<ViewState, { kind: 'html' }>>(page, 'capture');
  expect(saved.anchor.id).toBe(outline[0].children[0].id);
  await call(page, 'restore', saved); await call(page, 'restore', saved); await call(page, 'show');
  await expect.poll(async () => (await call<Extract<ViewState, { kind: 'html' }>>(page, 'capture')).anchor.id).toBe(saved.anchor.id);
  const failed = await call<{ retained: boolean }>(page, 'reload', true); expect(failed.retained).toBe(true);
  await call(page, 'reload');
  const restored = await call<Extract<ViewState, { kind: 'html' }>>(page, 'capture'); expect(restored.anchor.id).toBe(saved.anchor.id);
  await call(page, 'dispose'); expect(await page.locator('iframe').count()).toBe(0);
});

test('has useful empty/hidden-body notices and block plus ratio fallbacks without headings', async ({ page }) => {
  await call(page, 'open', 'empty'); await expect(page.frameLocator('#host iframe').getByRole('status')).toContainText('可能依赖 JavaScript');
  await call(page, 'open', 'hidden'); await expect(page.frameLocator('#host iframe').getByRole('status')).toBeVisible();
  await call(page, 'open', 'plain'); expect(await call(page, 'outline')).toEqual([]);
  await call(page, 'restore', { kind: 'html', anchor: { id: null, ratio: 0, fallbackRatio: .65 } });
  const saved = await call<Extract<ViewState, { kind: 'html' }>>(page, 'capture'); expect(saved.anchor.fallbackRatio).toBeCloseTo(.65, 2); expect(saved.anchor.id).toMatch(/^ff-/);
  await call(page, 'restore', { kind: 'html', anchor: { id: 'ff-a-missing-1', ratio: .2, fallbackRatio: .4 } });
  expect((await call<Extract<ViewState, { kind: 'html' }>>(page, 'capture')).anchor.fallbackRatio).toBeCloseTo(.4, 2);
});

test('cancels reads, worker parsing and mounting idempotently', async ({ page }) => {
  for (const phase of ['read', 'parse', 'mount']) expect(await call(page, 'cancel', phase)).toBe(0);
});

test('ignores stale, wrong-source, wrong-token and malformed bridge messages', async ({ page }) => {
  await call(page, 'open'); const before = await call(page, 'capture');
  await page.evaluate(() => {
    const frame = document.querySelector('iframe')!, doc = frame.srcdoc;
    const token = /data-ff-token="([a-z0-9-]+)"/.exec(doc)![1], generation = /data-ff-generation="(\d+)"/.exec(doc)![1];
    const valid = { version: 1, sessionToken: token, generation: Number(generation), type: 'POSITION', payload: { anchorId: null, ratio: 0, fallbackRatio: .9, headingId: null } };
    for (const event of [ { source: window, data: valid }, { source: frame.contentWindow, data: { ...valid, sessionToken: 'x'.repeat(32) } },
      { source: frame.contentWindow, data: { ...valid, generation: 0 } }, { source: frame.contentWindow, data: { ...valid, payload: { ...valid.payload, path: '/tmp/private' } } } ]) window.dispatchEvent(new MessageEvent('message', event));
    frame.contentWindow!.postMessage({ ...valid, type: 'NAVIGATE', requestId: 'ff-r-123', payload: { anchorId: null, ratio: 0, fallbackRatio: .9, url: 'https://blocked.invalid' } }, '*');
  });
  expect(await call(page, 'capture')).toEqual(before);
});

test('works through the real RendererHost stage/commit and failed/successful reload lifecycle', async ({ page }) => {
  const result = await call<{ retained: boolean; saved: Extract<ViewState, { kind: 'html' }>; restored: Extract<ViewState, { kind: 'html' }>; frames: number }>(page, 'actualHost');
  expect(result.retained).toBe(true); expect(result.saved.anchor.id).toBeTruthy();
  expect(result.restored.anchor.id).toBe(result.saved.anchor.id);
  expect(result.restored.anchor.fallbackRatio).toBeCloseTo(result.saved.anchor.fallbackRatio, 2); expect(result.frames).toBe(0);
});


// The fixture server reads the actual product CSP and emits real response headers.
// Route.fulfill would give Chromium a synthetic public address space and trigger LNA.
for (const name of ['product-script', 'full-product']) {
  test(`external local bridge works under inherited ${name} CSP without author script execution`, async ({ page }) => {
    const response = await page.goto(`/tests/html/fixture.html?parent-csp=${name}`);
    expect(response?.headers()['content-security-policy']).toContain("script-src 'self' 'wasm-unsafe-eval'");
    await page.waitForFunction(() => 'htmlTest' in window);
    await call(page, 'open');
    const frame = page.frameLocator('#host iframe');
    await expect(frame.locator('h1')).toContainText('第一章');
    expect(await frame.locator('body').getAttribute('data-pwn')).toBeNull();
    expect(await frame.locator('script').count()).toBe(1);
    await expect(frame.locator('script')).toHaveAttribute('src', /\/runtime\/html-product-bridge\.js$/);
    expect(await frame.locator('script').textContent()).toBe('');
    expect(await page.locator('#host iframe').getAttribute('sandbox')).toBe('allow-scripts');
    const outline = await call<OutlineItem[]>(page, 'outline');
    await call(page, 'navigate', outline[0].children[0].id);
    const saved = await call<Extract<ViewState, { kind: 'html' }>>(page, 'capture');
    expect(saved.anchor.id).toBe(outline[0].children[0].id);
    await call(page, 'restore', saved);
    const host = await call<{ retained: boolean; saved: Extract<ViewState, { kind: 'html' }>; restored: Extract<ViewState, { kind: 'html' }> }>(page, 'actualHost');
    expect(host.retained).toBe(true); expect(host.restored.anchor.id).toBe(host.saved.anchor.id);
  });
}
for (const source of ['style', 'stylesheet']) for (const media of ['print', 'screen']) {
  test(`${source} preserves ${media} media applicability`, async ({ page }) => {
    const sheet = source === 'style' ? `<style media="${media}">#subject{display:none}</style>` : `<link rel="stylesheet" href="print.css" media="${media}">`;
    await call(page, 'openMarkup', `${sheet}<h1>Always visible</h1><p id="subject">Screen paragraph</p>`);
    const frame = page.frameLocator('#host iframe');
    if (media === 'print') await expect(frame.locator('#subject')).toBeVisible();
    else await expect(frame.locator('#subject')).toBeHidden();
    await expect(frame.locator('style[media]')).toHaveAttribute('media', media);
    expect(await page.evaluate(() => (window as any).htmlTest.events.some((event: any) => event.type === 'empty'))).toBe(false);
  });
}
test('reports concrete remote/CSS references and reasons to the main application without network reads', async ({ page }) => {
  const requests: string[] = []; page.on('request', request => { if (request.url().includes('filtered.invalid')) requests.push(request.url()); });
  await call(page, 'openMarkup', `<style>@import "https://filtered.invalid/theme.css";p{background:url(https://filtered.invalid/background.png)}@font-face{font-family:remote;src:url(https://filtered.invalid/font.woff2)}</style><img src="https://filtered.invalid/picture.png"><p>Static body</p>`);
  const diagnostics = await page.evaluate(() => (window as any).htmlTest.resourceDiagnostics) as Array<{ code: string; reference: string; reason: string }>;
  for (const name of ['theme.css', 'background.png', 'font.woff2', 'picture.png']) {
    expect(diagnostics).toContainEqual(expect.objectContaining({ code: 'RESOURCE_REMOTE', reference: `https://filtered.invalid/${name}`, reason: expect.any(String) }));
  }
  const labels = await page.evaluate(() => (window as any).htmlTest.events.filter((event: any) => event.type === 'diagnostic').map((event: any) => event.error.detail?.resourceLabel));
  expect(labels).toContain('https://filtered.invalid/picture.png'); expect(labels).toContain('https://filtered.invalid/theme.css');
  expect(requests).toEqual([]);
  expect(await page.locator('#host iframe').getAttribute('srcdoc')).not.toContain('filtered.invalid');
});
