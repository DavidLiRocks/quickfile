import { expect, test, type Page } from '@playwright/test';
import { verifyOriginals, sha256 } from './fixtures.mjs';
import { gateVersion, fixtureTitle, minimumTitle, fixtureScenarios, minimumScenarios } from './result-contract.mjs';
const execution = JSON.parse(process.env.QF_PREVIEW_EXECUTION ?? '{}');
const { fixtures } = await verifyOriginals();
const settled = (page: Page) => page.evaluate(() => window.previewRegression.settled());
const status = (page: Page) => page.evaluate(() => window.previewRegression.status());

test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', route => /^(blob:|data:|about:)/.test(route.request().url()) || route.request().url().startsWith(baseURL!) ? route.continue() : route.abort('blockedbyclient'));
  await page.goto('/tests/m03-r/fixture.html'); await page.waitForFunction(() => !!window.previewRegression);
});
for (const fixture of fixtures) test(fixtureTitle(fixture.id), async ({ page }, info) => {
  const errors: string[] = [], outbound: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (!request.url().startsWith(new URL(page.url()).origin) && !/^(data:|blob:|about:)/.test(request.url())) outbound.push(request.url()); });
  await page.evaluate(f => window.previewRegression.open(f.id, f.kind as 'html' | 'markdown', f.text), fixture); await settled(page);
  await expect(page.locator('.rw-body')).toHaveAttribute('data-mode', 'preview');
  const visited: Array<{id: string; found: boolean; visible: boolean}> = [], images: Array<{mime: string; width: number; height: number}> = [], diagrams: Record<string, unknown>[] = [];
  let eof: boolean, passiveBreak = false;
  const headings = await page.evaluate(() => window.previewRegression.headings());
  expect(headings).toHaveLength(fixture.headings); expect(new Set(headings.map(h => h.id)).size).toBe(fixture.headings);
  expect((await status(page)).events.filter(e => e.type === 'failed' || e.code)).toEqual([]);
  expect((await status(page)).resourceReads).toEqual([]); expect((await status(page)).activations).toEqual([]);
  const modes = [];
  for (const mode of ['source', 'split', 'preview'] as const) {
    await page.evaluate(mode => window.previewRegression.mode(mode), mode); await settled(page);
    await expect(page.locator('.rw-body')).toHaveAttribute('data-mode', mode);
    expect(await page.evaluate(() => window.previewRegression.source())).toBe(fixture.text); expect((await status(page)).dirty).toBe(false);
    modes.push({ mode, sourceVisible: await page.locator('.cm-editor').isVisible(), previewVisible: await page.locator('.rw-preview-root').isVisible() });
  }
  expect(modes.map(m => [m.mode, m.sourceVisible, m.previewVisible])).toEqual([['source', true, false], ['split', true, true], ['preview', false, true]]);
  if (fixture.kind === 'html') {
    const frame = page.frames().find(f => f !== page.mainFrame() && f.url() === 'about:srcdoc')!;
    const rootVariable = fixture.id === 'PREVIEW-TALKLITE' ? ['--ink', '#16313b'] : ['--ink', '#192b35'];
    expect(await frame.evaluate(key => getComputedStyle(document.documentElement).getPropertyValue(key).trim(), rootVariable[0])).toBe(rootVariable[1]);
    await expect(frame.locator('table')).toHaveCount(19);
    expect(await frame.locator('script:not([nonce]),[onclick],[onload],[onerror]').count()).toBe(0);
    const decoded = await frame.locator('img').evaluateAll(async nodes => Promise.all(nodes.map(async node => { const image = node as HTMLImageElement; await image.decode(); return { mime: image.src.match(/^data:([^;,]+)/)?.[1] ?? '', width: image.naturalWidth, height: image.naturalHeight, src: image.src.slice(0, 30) }; })));
    images.push(...decoded);
    expect(decoded).toHaveLength(fixture.id === 'PREVIEW-ARM-LITE' ? 5 : 0); expect(decoded.every(image => image.width > 0 && image.height > 0)).toBe(true);
    if (fixture.id === 'PREVIEW-ARM-LITE') {
      const diagram = frame.locator('img[data-qf-inline-svg]').first(); await expect(diagram).toBeVisible();
      await diagram.scrollIntoViewIfNeeded(); await info.attach('arm-structure-wide', { body: await page.screenshot(), contentType: 'image/png' });
      await page.setViewportSize({ width: 800, height: 560 });
      await page.evaluate(() => window.previewRegression.mode('split')); await settled(page);
      await expect(diagram).toHaveCSS('min-width', '650px');
      const geometry = await diagram.evaluate(node => ({ width: node.getBoundingClientRect().width, parentWidth: node.parentElement!.clientWidth, scrollWidth: node.parentElement!.scrollWidth }));
      expect(geometry.width).toBeGreaterThanOrEqual(650);
      await diagram.scrollIntoViewIfNeeded();
      await info.attach('arm-structure-split', { body: await page.screenshot(), contentType: 'image/png' });
      await page.setViewportSize({ width: 1180, height: 800 });
      await page.evaluate(() => window.previewRegression.mode('preview')); await settled(page);
    }
    if (fixture.id === 'PREVIEW-TALKLITE') {
      await expect(frame.locator('details')).toHaveCount(82); const details = frame.locator('details').first();
      const before = await details.evaluate(node => (node as HTMLDetailsElement).open); await details.locator('summary').click(); expect(await details.evaluate(node => (node as HTMLDetailsElement).open)).toBe(!before);
    }
    const positions = [];
    for (let index = 0; index < headings.length; index++) {
      await page.evaluate(i => window.previewRegression.navigate(i), index);
      const target = headings[index].target!;
      if (target.kind !== 'html') throw Error('WRONG_TARGET');
      const position = await frame.evaluate(id => {
        const element = document.querySelector<HTMLElement>(`[data-qf-anchor="${id}"]`); const rect = element?.getBoundingClientRect();
        return { id, found: !!element, top: rect?.top, height: rect?.height, visible: !!rect && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0, viewportHeight: innerHeight, scrollY, maxScroll: Math.max(0, document.documentElement.scrollHeight - innerHeight) };
      }, target.anchorId);
      expect(position.found).toBe(true); expect(position.visible, `${fixture.id} heading ${index}: ${JSON.stringify(position)}`).toBe(true); positions.push(position);
      visited.push(position);
      // Leave headroom for scroll/resize reports under the parent's 30 POSITION/s policy.
      await page.waitForTimeout(150);
    }
    await info.attach('all-heading-navigation', { body: JSON.stringify(positions, null, 2), contentType: 'application/json' });
    for (const viewport of [{ width: 800, height: 560 }, { width: 1180, height: 800 }]) {
      await page.setViewportSize(viewport); await settled(page); expect(await frame.locator('body').innerText()).not.toBe('');
      await info.attach(`html-${viewport.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    }
    await info.attach('actual-image-decodes', { body: JSON.stringify(decoded), contentType: 'application/json' });
    await frame.evaluate(() => { dispatchEvent(new Event('wheel')); scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }); });
    await page.waitForTimeout(100);
    eof = await frame.evaluate(() => document.body.innerText.trim().length > 0 && Math.abs(scrollY - Math.max(0, document.documentElement.scrollHeight - innerHeight)) < 2);
  } else {
    const blocks = page.locator('.qf-diagram'); await expect(blocks).toHaveCount(3);
    const outputs = [];
    for (let index = 0; index < 3; index++) {
      const block = blocks.nth(index); await block.scrollIntoViewIfNeeded(); await expect(block).toHaveAttribute('data-diagram-state', 'ready');
      const image = block.locator('img.qf-diagram-image'); await expect(image).toBeVisible(); expect(await image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      const output = await image.evaluate(async node => {
        const svg = await (await fetch((node as HTMLImageElement).src)).text(); const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
        return { viewBox: doc.documentElement.getAttribute('viewBox'), texts: [...doc.querySelectorAll('text')].map(n => ({ text: n.textContent, y: n.getAttribute('y') })), active: doc.querySelectorAll('script,foreignObject,a,image,animate,set').length };
      }); expect(output.active).toBe(0); outputs.push(output);
      if (index === 0) {
        const first = output.texts.find(t => t.text?.includes('SDK 输出事件对象React')), second = output.texts.find(t => t.text?.includes('经共享数据源渲染'));
        expect(first).toBeDefined(); expect(second).toBeDefined(); expect(Number(second!.y)).toBeGreaterThan(Number(first!.y));
        passiveBreak = true;
      }
      await block.locator('[data-diagram-action="expand"]').click(); await expect(page.locator('dialog[open]')).toBeVisible(); await page.keyboard.press('Escape');
      await block.locator('[data-diagram-action="source"]').click(); await expect(block.locator('.qf-diagram-source')).toBeVisible();
      if (index === 0) await expect(block.locator('.qf-diagram-source')).toContainText('<br/>');
      await block.locator('[data-diagram-action="source"]').click();
      const dimensions = await image.evaluate(node => ({ width: (node as HTMLImageElement).naturalWidth, height: (node as HTMLImageElement).naturalHeight }));
      diagrams.push({ index: index + 1, ...dimensions, sourceSha256: sha256(await block.locator('.qf-diagram-source code').textContent() ?? ''), active: output.active, rendered: true, modal: true, sourceView: true });
    }
    for (let index = 0; index < headings.length; index++) {
      await page.evaluate(i => window.previewRegression.navigate(i), index); await settled(page);
      const target = headings[index].target!; if (target.kind !== 'markdown') throw Error('WRONG_TARGET');
      await expect(page.locator(`[id="${target.blockId}"]`)).toBeInViewport();
      visited.push({ id: target.blockId, found: true, visible: true });
    }
    await info.attach('three-product-SVG-outputs', { body: JSON.stringify(outputs, null, 2), contentType: 'application/json' });
    await info.attach('chatkit-last', { body: await page.screenshot(), contentType: 'image/png' });
    eof = await page.locator('.qf-md-preview').evaluate(element => { element.dispatchEvent(new Event('wheel')); element.scrollTo({ top: element.scrollHeight, behavior: 'instant' }); return element.textContent!.trim().length > 0 && Math.abs(element.scrollTop - (element.scrollHeight - element.clientHeight)) < 2; });
  }
  expect(eof).toBe(true);
  await page.evaluate(() => window.previewRegression.reload()); await settled(page); expect((await status(page)).outlineCount).toBe(fixture.headings);
  // Same-byte revision exercises the production update/stale-publication path.
  // Native filesystem watchers and adoption remain the M03-2/M5 acceptance layer.
  await page.evaluate(text => window.previewRegression.update(text), fixture.text); await settled(page);
  expect((await status(page)).outlineCount).toBe(fixture.headings); expect((await status(page)).events.filter(e => e.type === 'failed' || e.code)).toEqual([]);
  await page.evaluate(() => window.previewRegression.clear()); await settled(page);
  const released = await status(page); expect(released.iframes).toBe(0); expect(released.urls).toBe(0); expect(released.workers).toBe(0);
  await page.evaluate(f => window.previewRegression.open(f.id, f.kind as 'html' | 'markdown', f.text), fixture); await settled(page); expect((await status(page)).outlineCount).toBe(fixture.headings);
  await page.evaluate(() => window.previewRegression.dispose()); expect((await status(page)).workers).toBe(0); expect((await status(page)).urls).toBe(0);
  expect(errors).toEqual([]); expect(outbound).toEqual([]);
  expect(sha256(fixture.text)).toBe(fixture.sha256);
  await info.attach('preview-scenario-result', { body: JSON.stringify({ schemaVersion: 1, gateVersion, ...execution, browser: info.project.name, id: fixture.id, fixtureSha256: fixture.sha256, scenarios: fixtureScenarios, modes, headings: visited, images, diagrams, passiveBreak, eof, diagnostics: [], outbound, pageErrors: errors, released }), contentType: 'application/json' });
  await info.attach('identity-modes-release', { body: JSON.stringify({ id: fixture.id, sha256: fixture.sha256, modes, released, environment: { browser: info.project.name, version: page.context().browser()?.version(), userAgent: await page.evaluate(() => navigator.userAgent) }, installedWK: 'unverified', systemQuickLook: 'unverified', automaticFilesystemUpdate: 'unverified' }, null, 2), contentType: 'application/json' });
});

test(minimumTitle, async ({ page }, info) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const source = '<style>:root{--color:rgb(12,34,56);--image:url(https://blocked.invalid/unused);--bad:{opaque:value};--safe:var(--color,red)}p{color:var(--safe)}@media(max-width:800px){p{color:rgb(65,43,21)}}</style><h1>Safe</h1><p id="subject">readable</p><details id="fold"><summary>Native folding</summary><h2 id="fold-target">Nested heading</h2></details><script>window.compromised=true</script>';
  await page.evaluate(text => window.previewRegression.open('css-minimum', 'html', text), source); await settled(page);
  const frame = page.frames().find(f => f !== page.mainFrame())!;
  await expect(frame.locator('#subject')).toHaveCSS('color', 'rgb(12, 34, 56)');
  const diagnostics = (await status(page)).events.filter(e => e.code).map(e => e.code); expect(diagnostics).toContain('RESOURCE_REMOTE'); expect(diagnostics).toContain('CSS_INVALID');
  await page.setViewportSize({ width: 800, height: 560 }); await expect(frame.locator('#subject')).toHaveCSS('color', 'rgb(65, 43, 21)');
  expect(await frame.locator('#fold').evaluate(node => (node as HTMLDetailsElement).open)).toBe(false);
  await page.evaluate(() => window.previewRegression.navigate(1));
  expect(await frame.locator('#fold').evaluate(node => (node as HTMLDetailsElement).open)).toBe(true);
  await expect(frame.locator('#fold-target')).toBeInViewport();
  const folded = '<style>body{height:4000px;margin:0}h2{margin-top:1000px}h3{margin-top:400px}</style><h1 id="top">Top</h1><details id="outer"><summary>Outer</summary><h2 id="nested">Nested heading</h2><details id="inner"><summary>Inner</summary><h3 id="deep">Deep heading</h3></details></details><p>End</p>';
  await page.evaluate(text => window.previewRegression.open('manual-details', 'html', text), folded); await settled(page);
  const manual = page.frames().find(f => f !== page.mainFrame())!;
  for (let round = 0; round < 2; round++) {
    await manual.locator('#outer > summary').click();
    expect(await manual.locator('#outer').evaluate(node => (node as HTMLDetailsElement).open)).toBe(true);
    await page.evaluate(() => window.previewRegression.navigate(1)); await expect(manual.locator('#nested')).toBeInViewport();
    await manual.locator('#inner > summary').click();
    await page.evaluate(() => window.previewRegression.navigate(2)); await expect(manual.locator('#deep')).toBeInViewport();
    await manual.evaluate(() => setTimeout(() => dispatchEvent(new Event('resize')), 25));
    await page.evaluate(() => window.previewRegression.navigate(0)); await page.waitForTimeout(60); await expect(manual.locator('#top')).toBeInViewport();
    await manual.locator('#outer > summary').click();
    expect(await manual.locator('#outer').evaluate(node => (node as HTMLDetailsElement).open)).toBe(false);
    await page.evaluate(() => window.previewRegression.navigate(0));
    expect(await manual.locator('#outer').evaluate(node => (node as HTMLDetailsElement).open)).toBe(false);
    await page.waitForTimeout(200);
  }
  await page.evaluate(() => window.previewRegression.navigate(2)); await expect(manual.locator('#deep')).toBeInViewport();
  expect((await status(page)).events.filter(e => e.code)).toEqual([]);
  await manual.evaluate(() => setTimeout(() => dispatchEvent(new Event('resize')), 100));
  await page.evaluate(text => window.previewRegression.open('min-height-details', 'html', text), folded.replace('height:4000px', 'min-height:4000px')); await settled(page);
  const minHeight = page.frames().find(f => f !== page.mainFrame())!;
  await minHeight.locator('#outer > summary').click(); await page.evaluate(() => window.previewRegression.navigate(1)); await expect(minHeight.locator('#nested')).toBeInViewport();
  const hrefCases = ['href="#modern" xlink:href="#legacy"', 'xlink:href="#legacy" href="#modern"', 'xlink:href="#legacy"', 'href="https://blocked.invalid/x" xlink:href="#legacy"', 'href="" xlink:href="#legacy"', 'href="#modern" xlink:href="#modern"'];
  const dualSvg = hrefCases.map(attributes => `<svg xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 100"><defs><path id="modern" d="M10 30L190 30"/><path id="legacy" d="M10 70L190 70"/></defs><rect width="200" height="100" fill="white"/><text><textPath ${attributes}>Hello</textPath></text></svg>`).join('');
  await page.evaluate(text => window.previewRegression.open('svg-dual-href', 'html', text), '<h1>SVG references</h1>' + dualSvg); await settled(page);
  const svgFrame = page.frames().find(f => f !== page.mainFrame())!;
  const svgReferences = await svgFrame.locator('img').evaluateAll(async nodes => Promise.all(nodes.map(async node => {
    const image = node as HTMLImageElement; await image.decode();
    const source = new TextDecoder().decode(Uint8Array.from(atob(image.src.split(',')[1]), c => c.charCodeAt(0)));
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
    return { href: doc.querySelector('textPath')?.getAttribute('href') ?? null, hrefCount: doc.querySelectorAll('textPath[href]').length, width: image.naturalWidth, height: image.naturalHeight, xmlError: !!doc.querySelector('parsererror') };
  })));
  expect(svgReferences.map(svg => svg.href)).toEqual(['#modern', '#modern', '#legacy', null, null, '#modern']);
  expect(svgReferences.every(svg => svg.width > 0 && svg.height > 0 && !svg.xmlError)).toBe(true);
  await page.waitForTimeout(150); await expect(svgFrame.locator('h1')).toHaveText('SVG references'); expect((await status(page)).events.filter(e => e.code)).toEqual([]);
  for (const br of ['<br>', '<br/>', '<br />']) {
    await page.evaluate(text => window.previewRegression.open('positive-' + text.length, 'markdown', text), '```mermaid\nsequenceDiagram\nA<<->>B: first#59;' + br + 'second\nNote over A,B: note' + br + 'next\n```');
    await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'ready');
  }
  for (const [active, expectedCode] of [
    ['Note over A: x<br onload="evil()">y', 'DIAGRAM_ACTIVE_CONTENT'],
    ['Note over A: x<br/>y<script>evil()</script>', 'DIAGRAM_ACTIVE_CONTENT'],
    ['click A callback', 'DIAGRAM_ACTIVE_CONTENT'],
    ['%%{init:{"securityLevel":"loose"}}%%', 'DIAGRAM_CONFIG_REJECTED'],
    ['A->>B: "text; participant C as first<br/>second"', 'DIAGRAM_ACTIVE_CONTENT'],
    [String.raw`A->>B: text\; participant C as first<br/>second`, 'DIAGRAM_ACTIVE_CONTENT'],
    ['Note over A: "text; participant C as first<br/>second"', 'DIAGRAM_ACTIVE_CONTENT'],
    [String.raw`Note over A: text\; title first<br/>second`, 'DIAGRAM_ACTIVE_CONTENT'],
  ] as const) {
    await page.evaluate(text => window.previewRegression.open('negative-' + text.length, 'markdown', text), '```mermaid\nsequenceDiagram\n' + active + '\n```');
    await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'error'); expect((await status(page)).events.some(e => e.code === expectedCode)).toBe(true);
  }
  const broken = '```mermaid\n---\n# retained source line\ntitle: "position"\n---\nsequenceDiagram\nA->>B: first<br/>second\ninvalid ?\n```';
  await page.evaluate(text => window.previewRegression.open('mapped-syntax-error', 'markdown', text), broken);
  await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'error');
  const reasons = (await status(page)).events.filter(e => e.code).map(e => String(e.detail?.resourceReason ?? '')).join('\n');
  expect(reasons).toMatch(/(?:Parse|Lexical) error on line [78]/);
  await page.evaluate(() => window.previewRegression.dispose()); expect((await status(page)).urls).toBe(0); expect((await status(page)).workers).toBe(0);
  expect(pageErrors).toEqual([]);
  await info.attach('preview-scenario-result', { body: JSON.stringify({ schemaVersion: 1, gateVersion, ...execution, browser: info.project.name, id: 'minimum', scenarios: minimumScenarios, breaks: ['<br>', '<br/>', '<br />'], activeRejections: 8, sourceMapping: true, detailsManual: true, svgReferences, released: await status(page) }), contentType: 'application/json' });
});
