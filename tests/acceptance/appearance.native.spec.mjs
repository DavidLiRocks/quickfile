import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { emptySession, fixture, invoke, oneVisibleReader, register, results } from './native-helpers.mjs';

// Reuse only the already signed, independently named v5 acceptance app. This
// phase neither builds nor touches dev.quickfile.reader or its restored session.
const v5Sha256 = '35d2bd22840eeda99239b0bcc4fd612b94aecd25f55b12e5e1d24a6d2acd1c03';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function setAppearance(value) {
  await invoke('plugin:window|set_theme', { label: 'main', value });
  if (value !== null) await browser.waitUntil(() => browser.execute(dark =>
    document.visibilityState === 'visible' && document.hasFocus()
      && matchMedia('(prefers-color-scheme: dark)').matches === dark, value === 'dark'),
  { timeout: 15000, timeoutMsg: `Real native ${value} appearance did not reach WK media` });
}

async function pixels(format, theme, runId) {
  const geometry = await browser.execute(format => {
    const rect = node => {
      if (!node) throw new Error('Required reader or shell node is missing');
      const r = node.getBoundingClientRect();
      return { x: Math.max(0, r.x + 2), y: Math.max(0, r.y + 2),
        width: Math.min(r.right, innerWidth) - Math.max(0, r.x) - 4,
        height: Math.min(r.bottom, innerHeight) - Math.max(0, r.y) - 4 };
    };
    const target = document.querySelector(format === 'pdf' ? '.qf-pdf-page[data-page="1"] canvas' : 'iframe.html-reader');
    const ancestors = [];
    for (let node = target; node; node = node.parentElement) {
      const css = getComputedStyle(node);
      ancestors.push({ tag: node.tagName, className: node.className, filter: css.filter,
        backdropFilter: css.backdropFilter, mixBlendMode: css.mixBlendMode, opacity: css.opacity });
    }
    const toolbar = document.querySelector('.toolbar'), toolbarRect = toolbar.getBoundingClientRect();
    const toolbarStyle = getComputedStyle(toolbar);
    const verticalBorders = ['.sidebar', '.outline-panel'].flatMap(selector => {
      const node = document.querySelector(selector);
      if (!node?.getClientRects().length) return [];
      const bounds = node.getBoundingClientRect(), css = getComputedStyle(node), left = selector === '.outline-panel';
      const width = parseFloat(left ? css.borderLeftWidth : css.borderRightWidth);
      return width > 0 ? [{ selector, x: left ? bounds.left + width / 2 : bounds.right - width / 2,
        color: left ? css.borderLeftColor : css.borderRightColor, width,
        ys: [.2, .5, .8].map(ratio => bounds.top + bounds.height * ratio) }] : [];
    });
    const value = { dark: matchMedia('(prefers-color-scheme: dark)').matches,
      shellBackground: getComputedStyle(document.querySelector('.workspace')).backgroundColor,
      viewport: { width: innerWidth, height: innerHeight },
      viewportDiagnostics: { devicePixelRatio, outerWidth, outerHeight, scrollX, scrollY,
        visual: visualViewport ? { width: visualViewport.width, height: visualViewport.height, scale: visualViewport.scale,
          offsetLeft: visualViewport.offsetLeft, offsetTop: visualViewport.offsetTop } : null,
        documentClient: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight },
        body: { width: document.body.clientWidth, height: document.body.clientHeight,
          scrollWidth: document.body.scrollWidth, scrollHeight: document.body.scrollHeight } },
      calibration: { borderY: toolbarRect.bottom - parseFloat(toolbarStyle.borderBottomWidth) / 2,
        borderWidth: parseFloat(toolbarStyle.borderBottomWidth), borderColor: toolbarStyle.borderBottomColor,
        backgroundAbove: getComputedStyle(document.querySelector('.workspace')).backgroundColor,
        xs: [toolbarRect.left + 5, toolbarRect.left + toolbarRect.width / 2, toolbarRect.right - 5], verticalBorders },
      reader: rect(target), ancestors,
      // A small interior toolbar patch avoids text, controls and the bottom rule.
      shell: { x: toolbarRect.x + 3, y: toolbarRect.y + 3, width: 8, height: 8 },
      ready: document.querySelector('.load-status')?.hidden && document.querySelector('.document-error')?.hidden };
    if (format === 'pdf') {
      const canvas = target, data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let white = 0, ink = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 240 && data[i + 1] > 240 && data[i + 2] > 240) white++;
        if (data[i] < 80 && data[i + 1] < 80 && data[i + 2] < 80) ink++;
      }
      value.canvas = { width: canvas.width, height: canvas.height, whiteFraction: white / (data.length / 4), ink,
        dataURL: canvas.toDataURL('image/png'), text: document.querySelector('.qf-pdf-page[data-page="1"] .qf-pdf-text')?.textContent };
    } else {
      value.sandbox = target.getAttribute('sandbox');
      try { value.opaque = !target.contentDocument; } catch { value.opaque = true; }
    }
    return value;
  }, format);
  assert.equal(geometry.dark, theme === 'dark'); assert.equal(geometry.ready, true);
  for (const row of geometry.ancestors) {
    assert.equal(row.filter, 'none', `Reader ancestor filter: ${JSON.stringify(row)}`);
    assert.ok(!row.backdropFilter || row.backdropFilter === 'none');
    assert.equal(row.mixBlendMode, 'normal'); assert.equal(Number(row.opacity), 1);
  }
  if (format === 'html') { assert.equal(geometry.sandbox, 'allow-scripts'); assert.equal(geometry.opaque, true); }
  const base64 = await browser.takeScreenshot();
  const screenshot = path.join(results, `appearance-N30-${format}-${theme}-${runId}.png`);
  await writeFile(screenshot, Buffer.from(base64, 'base64'));
  const windowRect = await browser.getWindowRect();
  const viewportAfter = await browser.execute(() => ({ width: innerWidth, height: innerHeight }));
  // WDIO1.5.1 macOS uses WKWebView.takeSnapshot, not DOM serialization or
  // html2canvas. Decode that real composite into an unattached observer canvas.
  // The opaque HTML frame is never opened or given a new message/probe API.
  const composite = await browser.executeAsync((base64, geometry, done) => {
    const image = new Image();
    image.onerror = () => done({ observationFailure: 'Native snapshot PNG did not decode' });
    image.onload = () => {
      const diagnostics = { width: image.naturalWidth, height: image.naturalHeight,
        scaleX: image.naturalWidth / geometry.viewport.width, scaleY: image.naturalHeight / geometry.viewport.height };
      try {
        const scale = diagnostics.scaleX;
        diagnostics.aspectCompatible = Math.abs(diagnostics.scaleY - scale) <= 0.02;
        const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
        const color = css => {
          const values = css.match(/[\d.]+/g)?.map(Number);
          if (!values || values.length < 3 || values.length > 3 && values[3] !== 1)
            throw new Error(`Opaque calibration color unavailable: ${css}`);
          return values.slice(0, 3);
        };
        const pixel = (x, y) => {
          if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return null;
          return [...context.getImageData(x, y, 1, 1).data].slice(0, 3);
        };
        const close = (actual, expected) => !!actual && actual.every((value, i) => Math.abs(value - expected[i]) <= 8);
        const line = geometry.calibration, border = color(line.borderColor), above = color(line.backgroundAbove);
        if (!(line.borderWidth > 0) || Math.max(...border.map((value, i) => Math.abs(value - above[i]))) < 12)
          throw new Error('Shell border does not provide a distinguishable calibration landmark');
        // Search the actual snapshot for this existing three-point shell edge.
        // No titlebar constant, image stretching, reader-color target, or injected
        // marker is used to repair a viewport/snapshot aspect discrepancy.
        const candidates = [];
        for (let y = Math.ceil(3 * scale); y < canvas.height; y++) {
          if (line.xs.every(x => close(pixel(Math.floor(x * scale), y), border)
            && close(pixel(Math.floor(x * scale), y - Math.ceil(3 * scale)), above))) candidates.push(y);
        }
        const groups = [];
        for (const y of candidates) {
          const last = groups.at(-1);
          if (last && y === last.at(-1) + 1) last.push(y); else groups.push([y]);
        }
        diagnostics.calibration = { method: 'existing-shell-horizontal-edge-and-visible-vertical-borders',
          candidateRows: candidates, candidateGroups: groups, CSS: line };
        if (groups.length !== 1) throw new Error(`Native snapshot shell-edge calibration is ambiguous/unavailable: ${groups.length} groups`);
        const group = groups[0], yOffset = ((group[0] + group.at(-1)) / 2 + .5) / scale - line.borderY;
        diagnostics.calibration.yOffsetCSS = yOffset;
        diagnostics.calibration.vertical = line.verticalBorders.map(edge => ({ ...edge, checks: edge.ys.map(y => {
          const expected = color(edge.color), actual = pixel(Math.floor(edge.x * scale), Math.floor((y + yOffset) * scale));
          return { y, expected, actual, matched: close(actual, expected) };
        }) }));
        diagnostics.calibration.verified = diagnostics.calibration.vertical.length > 0
          && diagnostics.calibration.vertical.every(edge => edge.checks.every(row => row.matched));
        // Aspect protection remains: a mismatched image is usable only after
        // independent shell edges uniquely establish this uniform crop mapping.
        if (!diagnostics.aspectCompatible && !diagnostics.calibration.verified)
          throw new Error('WK snapshot/viewport aspect mismatch without a verified mapping');
        if (!diagnostics.calibration.verified)
          throw new Error('Snapshot horizontal scale/origin is not confirmed by the visible shell vertical border(s)');
        const sample = rect => {
          const x = Math.ceil(rect.x * scale), y = Math.ceil((rect.y + yOffset) * scale);
          const width = Math.floor(rect.width * scale), height = Math.floor(rect.height * scale);
          if (width < 4 || height < 4) throw new Error('Reader sample is not visibly sized');
          if (x < 0 || y < 0 || x + width > canvas.width || y + height > canvas.height)
            throw new Error('Calibrated observer crop is outside the native screenshot; no padding/clipping assumed');
          const data = context.getImageData(x, y, width, height).data;
          let white = 0, ink = 0, blue = 0, gray = 0, r = 0, g = 0, b = 0;
          for (let i = 0; i < data.length; i += 4) {
            const red = data[i], green = data[i + 1], blueChannel = data[i + 2];
            r += red; g += green; b += blueChannel;
            if (red > 240 && green > 240 && blueChannel > 240) white++;
            if (red < 80 && green < 80 && blueChannel < 80) ink++;
            if (red < 70 && green > 45 && green < 135 && blueChannel > 100 && blueChannel < 210 && blueChannel - red > 60) blue++;
            if (red > 120 && red < 155 && Math.abs(red - green) < 4 && Math.abs(red - blueChannel) < 4) gray++;
          }
          const n = data.length / 4;
          return { x, y, width, height, pixels: n, whiteFraction: white / n, ink, blue, gray, averageRGB: [r / n, g / n, b / n] };
        };
        done({ ...diagnostics, scale, shell: sample(geometry.shell), reader: sample(geometry.reader) });
      } catch (cause) { done({ ...diagnostics, observationFailure: String(cause) }); }
    };
    image.src = 'data:image/png;base64,' + base64;
  }, base64, geometry);
  if (geometry.canvas) {
    geometry.canvas.pngSha256 = hash(Buffer.from(geometry.canvas.dataURL.split(',')[1], 'base64'));
    delete geometry.canvas.dataURL;
    assert.ok(geometry.canvas.whiteFraction > 0.75 && geometry.canvas.ink > 100, 'PDF raw page must contain white paper and actual ink');
    assert.match(geometry.canvas.text, /QuickFile PDF page 1/);
  }
  if (viewportAfter.width !== geometry.viewport.width || viewportAfter.height !== geometry.viewport.height)
    composite.observationFailure = 'Viewport changed while the native screenshot was being captured';
  const record = { format, theme, screenshot, screenshotSha256: hash(Buffer.from(base64, 'base64')),
    ...geometry, windowRect, viewportAfter, composite };
  // Retain geometry and even failed composites before asserting any result.
  await writeFile(screenshot.replace(/\.png$/, '.json'), JSON.stringify(record, null, 2) + '\n');
  return record;
}

function assertOriginalColors(observed) {
  assert.ok(observed.composite.reader.whiteFraction > 0.70, `${observed.format}/${observed.theme} composite paper is no longer white`);
  assert.ok(observed.composite.reader.ink > 100, 'Blank/placeholder output cannot prove original text colors');
  const shell = observed.composite.shell.averageRGB;
  assert.ok(observed.theme === 'dark' ? Math.max(...shell) < 100 : Math.min(...shell) > 230,
    `Actual shell pixels did not change to ${observed.theme}: ${shell}`);
  if (observed.format === 'html') {
    assert.ok(observed.composite.reader.blue > 30, 'Actual blue local CSS sentinel/border must remain blue');
    assert.ok(observed.composite.reader.gray > 200, 'Actual gray local image must remain visible');
  }
}

describe('Dedicated v5 native PDF/HTML original-color appearance', () => {
  before(async () => {
    const app = process.env.QUICKFILE_ACCEPTANCE_APP;
    const plist = await readFile(path.resolve(path.dirname(app), '../Info.plist'), 'utf8');
    assert.match(plist, /<key>CFBundleIdentifier<\/key>\s*<string>dev\.quickfile\.acceptance<\/string>/);
    assert.equal(hash(await readFile(app)), v5Sha256, 'This prepared phase is pinned to the existing dedicated v5 app');
    for (const id of ['PDF-PLAIN', 'HTML-A', 'HTML-CSS', 'HTML-CSS-NESTED', 'HTML-IMAGE', 'HTML-FONT', 'HTML-FONT-LICENSE']) {
      const entry = fixture.manifest.find(row => row.id === id); assert.ok(entry?.sha256, `Missing controlled fixture ${id}`);
      assert.equal(hash(await readFile(fixture.files[id])), entry.sha256, `Controlled fixture changed: ${id}`);
    }
    await emptySession();
  });
  it('N30 AC-34 native light/dark shell changes while PDF paper/ink and opaque HTML authored colors remain original', async function () {
    this.timeout(180000);
    const runId = (process.env.QUICKFILE_ACCEPTANCE_RUN_ID ?? 'unscoped').replace(/[^a-zA-Z0-9-]/g, '_');
    const report = { runId, phase: 'appearance', caseId: 'N30', executableSha256: v5Sha256,
      layer: 'actual v5 native-test WKWebView; not69009release/performance', observations: [],
      scope: 'Dedicated NSAppearance only; existing permissions/fixtures/license; no global OS theme, iframe access, production session or product mutation' };
    let failure;
    try {
      for (const [format, id] of [['pdf', 'PDF-PLAIN'], ['html', 'HTML-A']]) {
        await setAppearance('light'); await register([id]);
        await browser.waitUntil(() => browser.execute(format => {
          const errorsHidden = document.querySelector('.load-status')?.hidden && document.querySelector('.document-error')?.hidden;
          return errorsHidden && (format === 'pdf' ? !!document.querySelector('.qf-pdf-page[data-page="1"][data-state="ready"] canvas') : !!document.querySelector('iframe.html-reader'));
        }, format), { timeout: 30000, timeoutMsg: `Actual ${format} reader did not commit` });
        await oneVisibleReader();
        for (const theme of ['light', 'dark']) {
          await setAppearance(theme);
          // Actual pixel readiness waits for local CSS/image/font to paint. An
          // attempt lacking the sentinel is retained, never credited as a pass.
          let observed;
          await browser.waitUntil(async () => {
            observed = await pixels(format, theme, `${runId}-attempt${report.observations.length}`);
            report.observations.push(observed);
            assert.ok(!observed.composite.observationFailure, observed.composite.observationFailure);
            return format !== 'html' || observed.composite.reader.blue > 30 && observed.composite.reader.gray > 200;
          }, { timeout: 15000, interval: 300, timeoutMsg: 'Actual opaque HTML local colors/image never painted' });
          assertOriginalColors(observed);
        }
        const pair = report.observations.filter(row => row.format === format);
        const light = pair.find(row => row.theme === 'light'), dark = pair.findLast(row => row.theme === 'dark');
        assert.notEqual(light.shellBackground, dark.shellBackground, 'Shell computed colors must genuinely change');
        if (format === 'pdf') assert.equal(light.canvas.pngSha256, dark.canvas.pngSha256, 'Native theme must not rewrite PDF canvas colors');
      }
    } catch (cause) { failure = cause; report.failure = String(cause); }
    finally {
      try { await setAppearance(null); report.restoredSystemAppearance = true; }
      catch (cause) { report.restoreFailure = String(cause); failure ??= cause; }
      await writeFile(path.join(results, `appearance-observations-${runId}.json`), JSON.stringify(report, null, 2) + '\n');
    }
    if (failure) throw failure;
  });
});
