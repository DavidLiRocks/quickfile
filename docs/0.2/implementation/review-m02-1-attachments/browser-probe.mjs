import { chromium, webkit } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const dir = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(dir, '../../../..');
const files = ['src/ui/layout.ts', 'src/ui/shell.ts', 'src/ui/sidebar-drag.ts', 'src/ui/filename-label.ts', 'src/app/controller.ts', 'src/style.css', 'src/renderers/markdown/adapter.ts', 'src/renderers/markdown/markdown.css', 'tests/integration-shell/fixture.ts'];
const fingerprints = () => Object.fromEntries(files.map(f => [f, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex')]));
const result = { at: new Date().toISOString(), before: fingerprints(), browsers: {} };
for (const [name, engine] of Object.entries({ chromium, webkit })) {
  const browser = await engine.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
  const observation = [];
  const start = async (ids = ['md']) => {
    await page.goto('http://127.0.0.1:1477/tests/integration-shell/fixture.html');
    await page.waitForFunction(() => !!window.shellTest);
    await page.evaluate(ids => window.shellTest.open(ids), ids);
    await page.locator('.load-status').waitFor({ state: 'hidden' });
  };
  for (const side of ['sidebar', 'outline']) for (const cancel of ['Escape', 'pointercancel']) {
    await start();
    const splitter = page.locator(`.${side}-separator`), box = await splitter.boundingBox();
    await page.mouse.move(box.x + 4, 200); await page.mouse.down();
    await page.mouse.move(box.x + (side === 'sidebar' ? 44 : -44), 200, { steps: 5 });
    await page.waitForTimeout(30);
    if (cancel === 'Escape') await page.keyboard.press('Escape');
    else await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })));
    await page.mouse.up();
    await page.getByRole('button', { name: side === 'sidebar' ? '收起侧栏' : '大纲', exact: true }).click();
    observation.push(await page.evaluate(({ side, cancel }) => ({
      case: 'cancel then toggle', side, cancel,
      preferredVisible: window.shellTest.snapshot().layout[`${side}Visible`],
      effectiveVisible: getComputedStyle(document.querySelector(side === 'sidebar' ? '.sidebar' : '.outline-panel')).display !== 'none',
      previewLayout: window.shellTest.app().shell.previewLayout,
    }), { side, cancel }));
    await page.screenshot({ path: path.join(dir, `${name}-${side}-${cancel}.png`) });
  }
  await start(['md', 'other', 'html']);
  await page.evaluate(() => { window.shellTest.holdSaves(true); void window.shellTest.app().close('md'); });
  await page.locator('[data-document-id="md"]').waitFor({ state: 'detached' });
  await page.evaluate(() => { void window.shellTest.open(['pdf']); });
  await page.locator('[data-document-id="html"] .doc-activate').focus();
  await page.keyboard.press('ArrowDown');
  const selectedBeforeResult = await page.evaluate(() => window.shellTest.snapshot().activeDocumentId);
  await page.evaluate(() => window.shellTest.holdSaves(false));
  await page.evaluate(() => window.shellTest.app().operations);
  observation.push(await page.evaluate(selectedBeforeResult => ({ case: 'queued earlier batch after newer arrow',
    selectedBeforeResult, selectedAfterResult: window.shellTest.snapshot().activeDocumentId,
    focusedAfterResult: document.activeElement?.closest('[data-document-id]')?.getAttribute('data-document-id'),
  }), selectedBeforeResult));
  await page.screenshot({ path: path.join(dir, `${name}-queued-open.png`) });
  result.browsers[name] = observation;
  await browser.close();
}
result.after = fingerprints();
result.stable = JSON.stringify(result.before) === JSON.stringify(result.after);
fs.writeFileSync(path.join(dir, 'browser-probe.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
