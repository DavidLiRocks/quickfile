import { expect, test } from '@playwright/test';
import type { FormatLanguage } from '../../src/formatters/contracts';
const markdown = Array.from({ length: 24 }, (_, i) => `## Heading ${i}\n\n${'long wrapped source paragraph '.repeat(16)}\n\n| a | b |\n| - | - |\n| one | two |\n\n\`\`\`js\nconst x = ${i};\n\`\`\`\n\n`).join('');
test.beforeEach(async ({ page }) => { await page.goto('/tests/preview/fixture.html'); await page.waitForFunction(() => window.previewFixture?.ready); });
test('Markdown owns only preview and uses the actual external wrapped EditorHost block geometry both ways', async ({ page }) => {
  await page.evaluate(text => window.previewFixture.reset('markdown', text), markdown);
  expect(await page.locator('#preview .ff-md-source, #preview .ff-md-controls, #preview .ff-md-divider').count()).toBe(0);
  const heading = page.locator('#preview h2').nth(8);
  await page.locator('#source .cm-scroller').hover(); await page.mouse.wheel(0, 1);
  await page.evaluate(() => window.previewFixture.sourceTo(8 * 12)); await page.evaluate(() => window.previewFixture.settled());
  await page.evaluate(() => window.previewFixture.sourceTo(8 * 12)); await page.evaluate(() => window.previewFixture.settled());
  expect(Math.abs(await heading.evaluate(node => node.getBoundingClientRect().top - document.querySelector('.ff-md-preview')!.getBoundingClientRect().top))).toBeLessThanOrEqual(32);
  await page.locator('.ff-md-preview').evaluate(node => { node.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true })); const heading = node.querySelectorAll('h2')[12]!; node.scrollTop += heading.getBoundingClientRect().top - node.getBoundingClientRect().top; });
  await page.evaluate(() => window.previewFixture.settled());
  const delta = await page.evaluate(() => window.previewFixture.geometry().scrollTop - window.previewFixture.sourceLineY(12 * 12));
  expect(Math.abs(delta)).toBeLessThanOrEqual(32);
  const result = await page.evaluate(async text => { const p = window.previewFixture; const sameEditor = await p.update(`# Current draft\n\n${text}`); return { sameEditor, state: p.state(), stamp: p.events.filter(e => e.type === 'ready').at(-1)?.stamp }; }, markdown);
  expect(result.sameEditor).toBe(true); expect(result.state.dirty).toBe(true); expect(result.stamp?.bufferRevision).toBe(result.state.revision); await expect(page.locator('#preview h1')).toHaveText('Current draft');
});
test('HTML previews the unsaved draft in an opaque frame and preserves author margins/colors/image width', async ({ page }) => {
  const text = '<!doctype html><style>body{margin:3px;background:rgb(1,2,3);color:rgb(4,5,6)}img{width:1800px}</style><h1>Unsaved first</h1><img alt="author-size"><script>document.body.dataset.executed="yes";parent.__escape=true</script>';
  await page.evaluate(text => window.previewFixture.reset('html', text), text);
  const frame = page.frameLocator('#preview iframe'); await expect(frame.locator('h1')).toHaveText('Unsaved first');
  expect(await frame.locator('body').evaluate(node => ({ margin: getComputedStyle(node).margin, background: getComputedStyle(node).backgroundColor, color: getComputedStyle(node).color, executed: node.dataset.executed }))).toEqual({ margin: '3px', background: 'rgb(1, 2, 3)', color: 'rgb(4, 5, 6)', executed: undefined });
  expect(await frame.locator('img').evaluate(node => getComputedStyle(node).maxWidth)).toBe('none');
  expect(await frame.locator('body').evaluate(() => { try { void parent.document.body; return false; } catch { return true; } })).toBe(true);
  expect(await page.evaluate(async () => window.previewFixture.update('<h1>Current unsaved revision</h1><p>body</p>'))).toBe(true);
  await expect(page.frameLocator('#preview iframe').locator('h1')).toHaveText('Current unsaved revision');
  expect(await page.evaluate(() => window.previewFixture.calls)).toEqual([]);
  await page.evaluate(() => window.previewFixture.oversized());
  await expect(page.frameLocator('#preview iframe').locator('h1')).toHaveText('Current unsaved revision');
  expect(await page.evaluate(() => window.previewFixture.events.at(-1))).toMatchObject({ type: 'failed', retainedBody: true, renderedRevision: 1, stamp: { bufferRevision: 2 } });
});
test('text/code stay virtual and read-only; failed formatting shows current source with revision diagnostic', async ({ page }) => {
  await page.evaluate(() => window.previewFixture.reset('text', 'line\n'.repeat(49_999) + 'end'));
  expect(await page.locator('#preview .cm-line').count()).toBeLessThan(200); expect(await page.locator('#preview .cm-content').getAttribute('contenteditable')).toBe('false');
  const invalid = 'const broken = {';
  await page.evaluate(text => window.previewFixture.reset('code', text, 'javascript'), invalid);
  await expect(page.locator('#preview .cm-content')).toHaveText(invalid);
  expect(await page.evaluate(() => window.previewFixture.events.filter(e => e.type === 'renderer' && e.event.type === 'diagnostic').at(-1))).toMatchObject({ stamp: { bufferRevision: 0 }, event: { type: 'diagnostic', error: { code: 'FORMAT_SYNTAX' } } });
  expect(await page.evaluate(() => window.previewFixture.state())).toMatchObject({ text: invalid, dirty: false, revision: 0 });
});
test('product factory runs all nine code formatters plus HTML via same-origin offline assets without changing source', async ({ page }) => {
  const remote: string[] = [];
  await page.route('**/*', async route => { const url = route.request().url(); if (!url.startsWith('http://127.0.0.1:1463/') && !url.startsWith('blob:') && !url.startsWith('data:')) { remote.push(url); await route.abort(); } else await route.continue(); });
  const samples: Partial<Record<FormatLanguage, string>> = { json: '{"large":900719925474099312345,"a":2}', xml: '<root><a x="1"/><b/></root>', javascript: 'const x={a:1,b:2}', jsx: 'const X=()=> <div a="x">hello</div>', typescript: 'const x:number=1', tsx: 'const X=(): JSX.Element=> <div/>', css: 'p{color:red;margin:0}', python: 'x={"a":1,"b":2}', go: 'package main\nfunc main(){println("hello")}' };
  for (const [language, text] of Object.entries(samples)) {
    await page.evaluate(({ language, text }) => window.previewFixture.reset('code', text, language as FormatLanguage), { language, text });
    expect(await page.evaluate(() => window.previewFixture.state())).toMatchObject({ text, dirty: false, revision: 0 });
    const latest = await page.evaluate(() => window.previewFixture.events.filter(e => e.type === 'ready').at(-1)); expect(latest?.type).toBe('ready');
    await expect(page.locator('#preview .cm-content span').first()).toBeVisible();
    const diagnostics = await page.evaluate(() => { const p = window.previewFixture; const stamp = p.events.filter(e => e.type === 'ready').at(-1)!.stamp; return p.events.filter(e => e.stamp.requestId === stamp.requestId && e.type === 'renderer' && e.event.type === 'diagnostic'); }); expect(diagnostics, language).toEqual([]);
    if (language === 'json') await expect(page.locator('#preview .cm-content')).toContainText('900719925474099312345');
  }
  const html = '<div    title="a">hello</div>', reply = await page.evaluate(text => window.previewFixture.formatHtml(text), html); expect(reply.ok).toBe(true); if (reply.ok) expect(reply.text).toBe('<div title="a">hello</div>');
  expect(remote).toEqual([]);
});
