import { webkit } from 'playwright';
import fs from 'node:fs';
const browser = await webkit.launch(); const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
await page.goto('http://127.0.0.1:1478/tests/workspace/fixture.html'); await page.waitForFunction(() => window.workspaceReady);
await page.evaluate(() => {
  window.pointerEvidence = [];
  for (const type of ['pointerdown', 'pointerup', 'gotpointercapture', 'lostpointercapture', 'click']) window.addEventListener(type, event => {
    const target = event.target;
    window.pointerEvidence.push({ type, pointerId: event.pointerId, target: target?.className?.baseVal ?? target?.className, label: target?.closest?.('[data-label]')?.getAttribute('data-label') });
  }, true);
});
const box = await page.locator('.rw-separator').boundingBox();
await page.mouse.move(box.x, 220); await page.mouse.down(); await page.mouse.move(900, 240, { steps: 5 });
await page.keyboard.press('Escape'); await page.mouse.up();
const button = page.getByRole('button', { name: '源文视图', exact: true });
await button.click(); const afterFirstClick = await page.evaluate(() => window.workspaceTest.workspace.captureView());
await button.click(); const afterSecondClick = await page.evaluate(() => window.workspaceTest.workspace.captureView());
const result = { afterFirstClick, afterSecondClick, events: await page.evaluate(() => window.pointerEvidence) };
fs.writeFileSync(new URL('./reviewer-splitter-webkit.json', import.meta.url), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2)); await browser.close();
