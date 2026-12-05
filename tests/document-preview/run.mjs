import { chromium, webkit } from '@playwright/test';
import { createServer as createViteServer } from 'vite';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import MarkdownIt from 'markdown-it';

// User documents are optional external test data, never executable instructions.
const inputDirectory = process.env.QF_DOCUMENT_DIRECTORY;
const names = ['agent网络分析.md', 'chatkit-direct.md', '从复杂度阈值到可控临界动力学单元.md', '自复制构造器复杂度上升实验方案.md', 'rag_retrieval_and_gpu_sizing_zh_cn.md', 'robot-datasets.md', 'simulation-platforms.md'];
const synthetic = '# Complete preview\n\n' + '- [x] text **bold**\n'.repeat(300) + '\n| A | B |\n| --- | --- |\n| one | two |\n\n$x_t^2$\n\n$$\n\\frac{1}{2}\\sqrt{x}\n$$\n\n```mermaid\nsequenceDiagram\nA->>B: first<br/>second\n```\n\n# End\n';
const inputs = inputDirectory ? await Promise.all(names.map(async name => ({ name, text: await readFile(path.join(inputDirectory, name), 'utf8') }))) : [{ name: 'complete.md', text: synthetic }];
const md = new MarkdownIt('commonmark').enable(['table', 'strikethrough']);
const output = path.resolve('test-results/document-preview', inputDirectory ? 'originals-browser' : 'browser'); await mkdir(output, { recursive: true });
const assetRoot = path.resolve('dist-quicklook/QuickFileQuickLook.appex/Contents/Resources/Assets');
const assetServer = createServer(async (req, res) => {
  try {
    const file = path.resolve(assetRoot, '.' + new URL(req.url, 'http://fixture.invalid').pathname);
    if (!file.startsWith(assetRoot + path.sep)) throw Error('OUTSIDE');
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' })[path.extname(file)] ?? 'application/octet-stream'); res.end(await readFile(file));
  } catch { res.statusCode = 404; res.end(); }
});
const vite = await createViteServer({ configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0 }, worker: { format: 'es' } });
await vite.listen(); await new Promise(resolve => assetServer.listen(0, '127.0.0.1', resolve));
const productOrigin = vite.resolvedUrls.local[0].replace(/\/$/, ''), quicklookOrigin = `http://127.0.0.1:${assetServer.address().port}`;
const report = [];
try {
  for (const [browserName, driver] of [['chromium', chromium], ['webkit', webkit]]) {
    const browser = await driver.launch();
    try {
      for (const surface of ['product', 'quicklook']) {
        const origin = surface === 'product' ? productOrigin : quicklookOrigin;
        const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
        const errors = [], outbound = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('request', request => { if (!request.url().startsWith(origin) && !/^(blob:|data:|about:)/.test(request.url())) outbound.push(request.url()); });
        await page.addInitScript(() => {
          window.qlMessages = []; window.qlImages = {};
          window.webkit = { messageHandlers: { quickLook: { async postMessage(message) {
            window.qlMessages.push(message);
            if (message.type !== 'imageResult') return true;
            const { requestId, reference } = message;
            const image = window.qlImages[reference];
            return image ? { requestId, status: 'loaded', dataURL: 'data:image/png;base64,' + image } : { requestId, status: 'unavailable' };
          } } } };
        });
        await page.goto(surface === 'product' ? origin + '/tests/document-preview/fixture.html' : origin + '/index.html');
        await page.waitForFunction(surface === 'product' ? () => !!window.documentPreview : () => !!window.quickFileQuickLook);
        for (const [index, input] of inputs.entries()) {
          const tokens = md.parse(input.text, {}), lines = input.text.split('\n');
          // Without the math extension, bare TeX '=' lines can look like Setext
          // headings. The originals use ATX headings, whose source is unambiguous.
          const tables = tokens.filter(t => t.type === 'table_open').length, headings = tokens.filter(t => t.type === 'heading_open' && /^ {0,3}#{1,6}\s/.test(lines[t.map[0]])).length;
          const images = {};
          for (const token of tokens.flatMap(t => t.children ?? [])) if (token.type === 'image') {
            const reference = token.attrGet('src'); assert(reference);
            if (reference.startsWith('data:image/png;base64,')) { images[reference] = reference.slice('data:image/png;base64,'.length); continue; }
            assert(inputDirectory && !path.isAbsolute(reference));
            const file = path.resolve(inputDirectory, reference); assert(file.startsWith(path.resolve(inputDirectory) + path.sep)); images[reference] = (await readFile(file)).toString('base64');
          }
          const expectedMath = input.name === names[2] ? 260 : input.name === names[3] ? 46 : input.name === 'complete.md' ? 2 : 0;
          const diagrams = tokens.filter(t => t.type === 'fence' && t.info.trim() === 'mermaid').length;
          await page.evaluate(async ({ surface, input, images, requestId }) => {
            if (surface === 'product') await window.documentPreview.open(input.name, input.text, images);
            else { window.qlImages = images; await window.quickFileQuickLook.render({ requestId, name: input.name, text: input.text, systemAppearance: 'light', preferredLanguages: ['zh-Hans'] }); }
          }, { surface, input, images, requestId: randomUUID() });
          if (surface === 'product' && expectedMath) console.log('parsed', input.name, await page.evaluate(text => window.documentPreview.parse(text), input.text));
          assert.equal(await page.locator('.qf-md-preview-content h1,.qf-md-preview-content h2,.qf-md-preview-content h3,.qf-md-preview-content h4,.qf-md-preview-content h5,.qf-md-preview-content h6').count(), headings, input.name);
          assert.equal(await page.locator('.qf-md-preview-content table').count(), tables, input.name);
          const math = await page.locator('[data-qf-math]').count(); assert.equal(math, expectedMath, input.name + ' math count');
          assert.equal(await page.locator('.katex-error,.qf-md-math-error').count(), 0, input.name + ' math errors');
          await page.evaluate(() => document.fonts.ready);
          assert.equal(await page.locator('.qf-diagram').count(), diagrams);
          for (let d = 0; d < diagrams; d++) {
            const diagram = page.locator('.qf-diagram').nth(d); await diagram.scrollIntoViewIfNeeded();
            await page.waitForFunction(index => document.querySelectorAll('.qf-diagram')[index]?.getAttribute('data-diagram-state') === 'ready', d, { timeout: 30_000 });
            assert(await diagram.locator('img').evaluate(image => image.naturalWidth > 0));
          }
          const decoded = await page.locator('.qf-md-preview-content > p > img').evaluateAll(nodes => Promise.all(nodes.map(async image => { await image.decode(); return { width: image.naturalWidth, height: image.naturalHeight }; })));
          assert.equal(decoded.length, Object.keys(images).length); assert(decoded.every(image => image.width > 0 && image.height > 0));
          if (surface === 'product') {
            for (const mode of ['source', 'split', 'preview']) { await page.evaluate(mode => window.documentPreview.mode(mode), mode); assert.equal(await page.locator('.rw-body').getAttribute('data-mode'), mode); assert.equal((await page.evaluate(() => window.documentPreview.status())).source, input.text); }
            assert.deepEqual((await page.evaluate(() => window.documentPreview.status())).failures, []);
          } else assert(!await page.locator('.ql-failure').count());
          // Mode changes schedule layout/anchor work. Let that layout settle
          // before the new user scroll, then check the resulting scroll state.
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await page.locator('.qf-md-preview').evaluate(node => { node.dispatchEvent(new Event('wheel')); node.scrollTop = node.scrollHeight; });
          await page.waitForFunction(() => { const node = document.querySelector('.qf-md-preview'); return Math.abs(node.scrollTop - Math.max(0, node.scrollHeight - node.clientHeight)) < 2; });
          const eof = true;
          await page.screenshot({ path: path.join(output, `${browserName}-${surface}-${index}-end.png`) });
          if (math) { await page.locator('[data-qf-math]').first().scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(output, `${browserName}-${surface}-${index}-math.png`) }); }
          report.push({ browser: browserName, surface, name: input.name, headings, tables, math, diagrams, images: decoded, eof });
          console.log(JSON.stringify(report.at(-1)));
        }
        assert.deepEqual(errors, []); assert.deepEqual(outbound, []); await page.close();
      }
    } finally { await browser.close(); }
  }
} finally { await vite.close(); await new Promise(resolve => assetServer.close(resolve)); await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n'); }
