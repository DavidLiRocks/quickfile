import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { activate, emptySession, mdReady, oneVisibleReader, outlineItem, outlineOpen, register, results, setControl } from './native-helpers.mjs';
const matrix = JSON.parse(await readFile(new URL('../fixtures/diagrams/matrix.json', import.meta.url), 'utf8'));
async function ready(index) {
  await browser.waitUntil(() => browser.execute(index => {
    const block = document.querySelectorAll('.ff-md-diagram')[index], image = block?.querySelector('img');
    return block?.dataset.diagramState === 'ready' && image?.complete && image.naturalWidth > 0;
  }, index), { timeout: 60000, timeoutMsg: `Product diagram ${index + 1} did not decode visibly` });
}
async function navigate(label) { await (await outlineItem(label)).click(); }
function imageObservation(index) {
  const block = document.querySelectorAll('.ff-md-diagram')[index], image = block?.querySelector('img');
  const preview = document.querySelector('.ff-md-preview');
  if (!image || !preview) return { state: block?.dataset.diagramState, visible: false };
  const rect = image.getBoundingClientRect(), bounds = preview.getBoundingClientRect(), style = getComputedStyle(image);
  return { state: block.dataset.diagramState, blockId: block.dataset.ffDiagram, nodeId: block.dataset.ffNode,
    src: image.src, complete: image.complete, width: image.naturalWidth, height: image.naturalHeight,
    rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
    visible: document.visibilityState === 'visible' && image.isConnected && !image.closest('[inert]') && style.visibility !== 'hidden' && style.display !== 'none'
      && rect.width > 0 && rect.height > 0 && rect.right > Math.max(0, bounds.left) && rect.left < Math.min(innerWidth, bounds.right)
      && rect.bottom > Math.max(0, bounds.top) && rect.top < Math.min(innerHeight, bounds.bottom) };
}
async function decodedVisible(index) {
  await ready(index);
  await browser.waitUntil(async () => (await browser.execute(imageObservation, index)).visible,
    { timeout: 10000, timeoutMsg: `Product diagram ${index + 1} is not visible in the committed preview` });
  const decoded = await browser.executeAsync((index, done) => {
    const image = document.querySelectorAll('.ff-md-diagram')[index]?.querySelector('img');
    if (!image) { done({ failure: 'Image disappeared before decode' }); return; }
    image.decode().then(() => done({ src: image.src }), cause => done({ failure: String(cause) }));
  }, index);
  assert.ok(!decoded.failure, `Diagram ${index + 1} decode failed: ${decoded.failure}`);
  const observed = await browser.execute(imageObservation, index);
  assert.equal(observed.state, 'ready'); assert.equal(observed.src, decoded.src);
  assert.ok(observed.blockId, 'Markdown diagram placeholder must expose data-ff-diagram');
  assert.equal(observed.blockId, observed.nodeId, 'M2 data-ff-diagram and data-ff-node must name the same placeholder');
  assert.ok(observed.complete && observed.width > 0 && observed.height > 0 && observed.visible, JSON.stringify(observed));
  return { ...observed, decoded: true };
}
function resourceObservation() {
  const probe = window.__FAST_FILE_ACCEPTANCE_PROBE__;
  if (!probe || typeof probe.snapshot !== 'function') throw new Error('EVIDENCE: acceptance resource probe is not installed in this build');
  return { activeDocumentId: document.querySelector('.doc-row.active')?.dataset.documentId, ...probe.snapshot() };
}
async function settledResources(documentId) {
  let value;
  await browser.waitUntil(async () => {
    value = await browser.execute(resourceObservation);
    return value.activeDocumentId === documentId && value.runs.length === 1 && value.runs[0].documentId === documentId;
  }, { timeout: 10000, timeoutMsg: `Disposed Markdown runs remained after switching to ${documentId}` });
  assert.ok(value.retainedBytes >= 0 && value.retainedBytes <= 4 * 1024 * 1024, 'Acceptance observation copy exceeds its 4 MiB bound');
  assert.ok(value.outputs >= 0 && value.outputs <= 64, 'Acceptance observation copy exceeds its 64-output bound');
  assert.equal(value.maxActive, 1, 'Actual controller events must observe layouts, with at most one active slot');
  for (const run of value.runs) {
    assert.ok(run.active >= 0 && run.active <= 1, 'Actual diagram controller exceeded one active layout');
    assert.ok(run.pending >= 0 && run.pending <= 20, 'Actual diagram queue exceeded its scheduling window');
    assert.ok(run.cacheBytes >= 0 && run.cacheBytes <= 16 * 1024 * 1024, 'Actual diagram cache exceeded its byte bound');
  }
  return value;
}
describe('Expanded actual product graph acceptance; existing real engines and native files', () => {
  before(emptySession);
  it('N12 AC-38 AC-39 AC-45 all 24 samples decode visibly; unavailable SVG semantics remain pending', async () => {
    await register(['MD-D']); await mdReady('Diagram matrix'); await outlineOpen();
    assert.equal(matrix.length, 24); assert.equal((await browser.$$('.ff-md-diagram')).length, matrix.length);
    const runId = process.env.FAST_FILE_ACCEPTANCE_RUN_ID ?? 'unscoped';
    const artifact = `diagrams-matrix-${runId.replace(/[^a-zA-Z0-9-]/g, '_')}`;
    const observations = [];
    for (let i = 0; i < matrix.length; i++) {
      await navigate(matrix[i].id);
      const rendering = await decodedVisible(i);
      const semantic = await browser.executeAsync((index, done) => {
        const block = document.querySelectorAll('.ff-md-diagram')[index], image = block.querySelector('img');
        const parse = (text, channel, extra = {}) => {
          try {
            const svg = new DOMParser().parseFromString(text, 'image/svg+xml');
            return { available: true, channel, ...extra, validSvg: svg.documentElement.localName === 'svg' && !svg.querySelector('parsererror'),
              text: [...svg.querySelectorAll('text')].map(node => node.textContent).join(' ').replace(/\s+/g, ' ').trim() };
          } catch (cause) { return { available: true, channel, ...extra, validSvg: false, parseError: String(cause), text: '' }; }
        };
        const probe = window.__FAST_FILE_ACCEPTANCE_PROBE__;
        if (probe !== undefined) {
          try {
            if (typeof probe.output !== 'function' || typeof probe.snapshot !== 'function') throw new Error('Acceptance probe API incomplete');
            // parser.ts emits both attributes from placeholder.id; an array index
            // or data-map-id would address a different/no observation.
            const blockId = block.dataset.ffDiagram;
            if (!blockId || blockId !== block.dataset.ffNode) throw new Error('Markdown placeholder identity missing/mismatched');
            const output = probe.output(blockId), snapshot = probe.snapshot();
            if (!output || typeof output.svg !== 'string' || !output.svg.length) throw new Error(`Ready block ${blockId} has no committed probe SVG`);
            const activeDocumentId = document.querySelector('.doc-row.active')?.dataset.documentId;
            const generations = snapshot.runs.filter(run => run.documentId === activeDocumentId).map(run => run.generation);
            const { svg, ...committed } = output;
            done(parse(svg, 'acceptance-probe', { committed, activeDocumentId, latestGeneration: Math.max(-1, ...generations),
              probeSnapshot: snapshot }));
          } catch (cause) { done({ available: false, channel: 'acceptance-probe', observationError: String(cause) }); }
          return;
        }
        // WKWebView can decode this Blob image while CSP blocks fetch(blob:).
        // Only a build without the observer uses this compatibility fallback.
        // A present probe with missing output is an evidence error, never pending.
        const controller = new AbortController(); let finished = false;
        const finish = value => { if (finished) return; finished = true; clearTimeout(timer); done(value); };
        const timer = setTimeout(() => { controller.abort(); finish({ available: false, channel: 'blob-fetch', reason: 'SVG observation timed out' }); }, 4000);
        void (async () => {
          let text;
          try {
            const response = await fetch(image.src, { signal: controller.signal });
            if (!response.ok) throw new Error(`SVG observation HTTP ${response.status}`);
            text = await response.text();
          } catch (cause) { finish({ available: false, channel: 'blob-fetch', reason: String(cause) }); return; }
          finish(parse(text, 'blob-fetch'));
        })();
      }, i);
      if (semantic.channel === 'acceptance-probe' && semantic.available) {
        const output = semantic.committed;
        const correct = output.phase === 'committed' && output.blockId === rendering.blockId && output.documentId === semantic.activeDocumentId
          && output.generation === semantic.latestGeneration && output.engine === matrix[i].engine
          && output.width > 0 && output.height > 0 && output.decodedWidth === rendering.width && output.decodedHeight === rendering.height;
        if (!correct) semantic.observationError = `Committed output identity/dimensions do not match the current decoded block: ${JSON.stringify(output)}`;
      }
      // SVG tspan wrapping can omit textual whitespace between painted lines;
      // keep the same whitespace normalization as the locked browser matrix.
      const labelText = semantic.available ? semantic.text.replace(/\s+/g, '') : '';
      const missingLabels = semantic.available ? matrix[i].labels.filter(label => !labelText.includes(label.replace(/\s+/g, ''))) : null;
      const entry = { id: matrix[i].id, engine: matrix[i].engine, rendering, expectedLabels: matrix[i].labels,
        semantic: { ...semantic, status: semantic.observationError ? 'failed' : !semantic.available ? 'pending-root-CUA' : semantic.validSvg && !missingLabels.length ? 'verified' : 'failed', missingLabels } };
      if (entry.semantic.status === 'pending-root-CUA') {
        entry.screenshot = `${artifact}-${matrix[i].id}.png`;
        try { await browser.saveScreenshot(path.join(results, entry.screenshot)); }
        catch (cause) { entry.screenshotError = String(cause); }
        console.log(JSON.stringify({ type: 'N12-semantic-pending', id: entry.id, reason: semantic.reason, screenshot: entry.screenshot }));
      }
      observations.push(entry);
      // Do not use the phase-N prefix: this is an observation attachment, not a planned case record.
      await writeFile(path.join(results, `${artifact}.json`), JSON.stringify({ runId, phase: 'diagrams', caseId: 'N12',
        scope: 'ready/decoded/visible samples; actual committed SVG labels via acceptance probe, else readable Blob fetch',
        observerOverhead: 'test-only probe retains up to 4 MiB / 64 outputs; not formal release RSS evidence',
        fullAcVerdict: 'pending-all-required-subcases', semanticVerified: observations.filter(row => row.semantic.status === 'verified').length,
        semanticPending: observations.filter(row => row.semantic.status === 'pending-root-CUA').map(row => row.id), observations }, null, 2) + '\n');
      assert.ok(!entry.screenshotError, `EVIDENCE: pending semantics screenshot failed for ${entry.id}: ${entry.screenshotError}`);
      assert.notEqual(entry.semantic.status, 'failed', `${entry.id}: current committed output and every expected SVG label are required: ${JSON.stringify(entry.semantic)}`);
    }
    await oneVisibleReader();
    // Root CUA must complete every pending semantic observation. Offline request counting is also separate.
  });
  it('N13 AC-39 AC-40 AC-43 AC-44 aliases, ambiguous/deferred/invalid/active definitions stay local', async () => {
    await register(['MD-ALIASES']); await mdReady('Alias and failure matrix'); await outlineOpen();
    assert.equal((await browser.$$('.ff-md-diagram')).length, 13, 'Unmarked ordinary code does not become a diagram');
    for (let i = 0; i < 6; i++) { await navigate(`Alias ${i + 1}`); await ready(i); }
    for (let i = 6; i < 13; i++) {
      await navigate(`Alias ${i + 1}`);
      await browser.waitUntil(() => browser.execute(index => ['unsupported', 'error'].includes(document.querySelectorAll('.ff-md-diagram')[index]?.dataset.diagramState), i), { timeout: 30000 });
      const actual = await browser.execute(index => {
        const block = document.querySelectorAll('.ff-md-diagram')[index]; return { source: block.querySelector('.ff-diagram-source')?.textContent, message: block.querySelector('.ff-diagram-status')?.textContent };
      }, i);
      assert.ok(actual.source?.length && actual.message?.length, `Block ${i + 1} lacks independent reason/source`);
    }
    assert.match(await browser.$('.ff-md-source pre').getText(), /ordinary code/); await oneVisibleReader();
  });
  it('N14 AC-41 AC-48 real wide diagram fits a minimum native window and Escape returns focus', async () => {
    await register(['MD-LARGE-DIAGRAM']); await mdReady('Wide diagram'); await ready(0);
    await browser.executeAsync(done => window.__TAURI_INTERNALS__.invoke('restore_window_size', { width: 800, height: 560 }).then(() => done(true), cause => done({ unavailable: String(cause) })));
    const documentsBefore = (await browser.$$('.doc-row')).length;
    const expand = await browser.$('[data-diagram-action="expand"]'); await expand.click();
    await browser.$('.ff-diagram-modal').$('button=适合窗口').click();
    const fit = await browser.execute(() => {
      const viewport = document.querySelector('.ff-diagram-modal-viewport'), image = viewport.querySelector('img'), rect = image.getBoundingClientRect();
      return { imageWidth: rect.width, imageHeight: rect.height, width: viewport.clientWidth, height: viewport.clientHeight };
    });
    assert.ok(fit.imageWidth <= fit.width + 1 && fit.imageHeight <= fit.height + 1, JSON.stringify(fit));
    const range = await browser.$('.ff-diagram-modal input[type="range"]');
    await setControl('.ff-diagram-modal input[type="range"]', '50', 'input'); assert.equal(await range.getValue(), '50');
    await setControl('.ff-diagram-modal input[type="range"]', '200', 'input'); assert.equal(await range.getValue(), '200');
    await browser.keys(['Meta', 'w']);
    assert.equal(await browser.$('.ff-diagram-modal').isExisting(), false);
    assert.equal((await browser.$$('.doc-row')).length, documentsBefore, 'Cmd-W closes top modal first');
    await expand.click();
    await browser.keys('Tab'); await browser.keys('Escape');
    assert.equal(await browser.$('.ff-diagram-modal').isExisting(), false);
    assert.equal(await expand.isFocused(), true);
    assert.equal((await browser.$$('.doc-row')).length, documentsBefore, 'Viewer must not add document entries');
  });
  it('N15 AC-47 AC-32 >20 targets progress, real queue stays serial and switched runs release observations', async () => {
    const a = (await register(['MD-LAZY'])).successes[0].document.id; await mdReady('Sixty four diagrams'); await outlineOpen();
    const runId = process.env.FAST_FILE_ACCEPTANCE_RUN_ID ?? 'unscoped';
    const report = { runId, phase: 'diagrams', caseId: 'N15', fullAcVerdict: 'pending-all-required-subcases',
      scope: 'actual diagram controllers, bounded observation retention and DOM sampling; not process RSS',
      observerOverhead: 'acceptance-only cleaned SVG copies, at most 4 MiB / 64 outputs; no formal release RSS conclusion', snapshots: [] };
    await browser.execute(() => {
      window.__acceptanceGraphProbe = { max: 0, controllerMax: 0, activeTotalMax: 0, stop: false };
      const frame = () => {
        const probe = window.__acceptanceGraphProbe;
        try {
          const value = window.__FAST_FILE_ACCEPTANCE_PROBE__.snapshot();
          probe.max = Math.max(probe.max, document.querySelectorAll('[data-diagram-state="rendering"]').length);
          probe.controllerMax = Math.max(probe.controllerMax, ...value.runs.map(run => run.active));
          probe.activeTotalMax = Math.max(probe.activeTotalMax, value.runs.reduce((total, run) => total + run.active, 0));
        } catch (cause) { probe.observationError = String(cause); probe.stop = true; }
        if (!probe.stop) requestAnimationFrame(frame);
      }; frame();
    });
    try {
      assert.equal((await browser.$$('.ff-md-diagram')).length, 64);
      await navigate('Lazy 64'); await ready(63);
      const lazy = await settledResources(a); report.snapshots.push({ stage: 'lazy-64-ready', value: lazy });
      assert.equal(lazy.runs[0].blocks, 64);
      const retained = await browser.execute(() => {
        const viewport = document.querySelector('.ff-md-preview').getBoundingClientRect();
        const blocks = [...document.querySelectorAll('.ff-md-diagram')], visible = blocks.filter(block => { const r = block.getBoundingClientRect(); return r.bottom > viewport.top && r.top < viewport.bottom; }).length;
        return { images: blocks.filter(block => block.querySelector('img')).length, visible };
      });
      assert.ok(retained.images <= retained.visible + 2, JSON.stringify(retained));
      const other = (await register(['MD-A'])).successes[0].document.id; await mdReady('Acceptance A');
      assert.equal((await browser.$$('.ff-md-diagram')).length, 0);
      const switched = await settledResources(other); report.snapshots.push({ stage: 'switched-to-no-diagrams', value: switched });
      assert.equal(switched.runs[0].blocks, 0); assert.equal(switched.runs[0].images, 0);
      assert.equal(switched.outputs, 0); assert.equal(switched.retainedBytes, 0, 'Old run SVG observation strings must be cleared');
      await activate(a, 'Sixty four diagrams'); await navigate('Lazy 1'); await ready(0);
      const returned = await settledResources(a); report.snapshots.push({ stage: 'returned-new-generation', value: returned });
      assert.ok(returned.runs[0].generation > lazy.runs[0].generation, 'Returning must observe a fresh renderer generation');
      await browser.$(`[data-document-id="${a}"] .close-document`).click(); await activate(other, 'Acceptance A');
      const closed = await settledResources(other); report.snapshots.push({ stage: 'closed-lazy-run', value: closed });
      assert.equal(closed.outputs, 0); assert.equal(closed.retainedBytes, 0);
      report.sampling = await browser.execute(() => { window.__acceptanceGraphProbe.stop = true; return { ...window.__acceptanceGraphProbe }; });
      assert.ok(!report.sampling.observationError, `EVIDENCE: ${report.sampling.observationError}`);
      assert.ok(report.sampling.max <= 1, `Observed ${report.sampling.max} simultaneously rendering product blocks`);
      assert.ok(report.sampling.controllerMax <= 1 && report.sampling.activeTotalMax <= 1, JSON.stringify(report.sampling));
      await oneVisibleReader();
    } catch (cause) { report.failure = String(cause); throw cause; }
    finally {
      await browser.execute(() => { if (window.__acceptanceGraphProbe) window.__acceptanceGraphProbe.stop = true; });
      await writeFile(path.join(results, `diagrams-resources-${runId.replace(/[^a-zA-Z0-9-]/g, '_')}.json`), JSON.stringify(report, null, 2) + '\n');
    }
  });
});
