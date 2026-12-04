/** Opt-in headless layout probe. Each sample owns a process group with a hard
 * watchdog, so pathological WebKit shaping cannot stall another test or native UI.
 * node tests/html/layout-cost.probe.mjs writes /tmp/quickfile-html-layout-cost.json. */
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from '@playwright/test';

if (process.argv[2] === '--sample') {
  const sample = JSON.parse(process.argv[3]);
  const browser = await ({ chromium, webkit }[sample.browser]).launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  const wallStart = performance.now();
  const result = await page.evaluate(async sample => {
    const frame = document.createElement('iframe'); frame.sandbox.add('allow-scripts');
    frame.style.cssText = 'width:736px;height:736px;border:0'; document.body.append(frame);
    const content = sample.pattern === 'unbroken' ? 'x'.repeat(sample.bytes)
      : sample.pattern === 'cjk' ? '中文'.repeat(Math.floor(sample.bytes / 6))
      : 'word '.repeat(Math.floor(sample.bytes / 5));
    const body = sample.unit === 'paragraphs' ? Array.from({ length: 128 }, () => `<p>${content}</p>`).join('')
      : sample.unit === 'spans' ? `<p>${Array.from({ length: 16 }, (_, i) => `<span>${content.slice(Math.floor(i * content.length / 16), Math.floor((i + 1) * content.length / 16))}</span>`).join('')}</p>`
      : sample.unit === 'wrap-p' ? `<p style="overflow-wrap:anywhere">${content}</p>` : `<${sample.unit}>${content}</${sample.unit}>`;
    const html = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><style>body{margin:24px;font:16px/1.5 serif}pre{white-space:pre}</style></head><body>${body}</body></html>`;
    const start = performance.now();
    await new Promise(resolve => { frame.onload = resolve; frame.srcdoc = html; });
    // Reading the frame element's box after load does not inspect its opaque DOM.
    frame.getBoundingClientRect(); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { elapsedMs: performance.now() - start, inputBytes: new TextEncoder().encode(html).length };
  }, sample);
  // Privileged test access forces actual frame layout and confirms the dimensions.
  const geometryStart = performance.now();
  const geometry = await page.frames()[1].evaluate(() => ({ height: document.documentElement.scrollHeight, width: document.documentElement.scrollWidth }));
  process.stdout.write(JSON.stringify({ ...sample, ...result, geometry, geometryMs: performance.now() - geometryStart, wallMs: performance.now() - wallStart }) + '\n');
  await browser.close();
} else {
  const results = [];
  for (const browser of ['chromium', 'webkit']) {
    const cases = process.env.HTML_LAYOUT_WRAP_ONLY === '1' ? [
      ...[8, 16, 32, 64, 128, 256].map(kib => ({ bytes: kib * 1024, pattern: 'unbroken', unit: 'wrap-p' })),
      { bytes: 64 * 1024, pattern: 'unbroken', unit: 'p' },
    ] : [
      ...[16, 32, 64, 128, 256, 512].map(kib => ({ bytes: kib * 1024, pattern: 'words', unit: 'p' })),
      { bytes: 64 * 1024, pattern: 'cjk', unit: 'p' },
      { bytes: 64 * 1024, pattern: 'words', unit: 'spans' },
      { bytes: 128 * 1024, pattern: 'words', unit: 'spans' },
      { bytes: 64 * 1024, pattern: 'unbroken', unit: 'pre' },
      { bytes: 40 * 1024, pattern: 'words', unit: 'paragraphs' },
    ];
    for (const sample of cases) {
      const result = await new Promise(resolve => {
        const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--sample', JSON.stringify({ browser, ...sample })], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '', errors = '', timedOut = false;
        const timer = setTimeout(() => { timedOut = true; process.kill(-child.pid, 'SIGKILL'); }, 8000);
        child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { errors += data; });
        child.on('close', code => {
          clearTimeout(timer);
          try { resolve(JSON.parse(output.trim().split('\n').at(-1))); }
          catch { resolve({ browser, ...sample, timedOut, exitCode: code, ...(errors ? { error: errors.slice(0, 2000) } : {}) }); }
        });
      });
      results.push(result); process.stdout.write(JSON.stringify(result) + '\n');
      await writeFile(process.env.HTML_LAYOUT_WRAP_ONLY === '1' ? '/tmp/quickfile-html-layout-wrap-cost.json' : '/tmp/quickfile-html-layout-cost.json', JSON.stringify(results, null, 2));
      if (result.timedOut) break;
    }
  }
}
