import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { emptySession, register, mdReady, outlineOpen, outlineItem, oneVisibleReader, results } from './native-helpers.mjs';
import { AC46_BLOCKS } from '../../src/testing/diagram-limit-inputs.ts';

const messages = { definition: '图表定义超出', model: '图表模型超出', svg: '图表输出超出' };
async function observation(index) {
  return browser.execute(index => {
    const block = document.querySelectorAll('.ff-md-diagram')[index], image = block?.querySelector('img');
    const preview = document.querySelector('.ff-md-preview');
    const rect = block?.getBoundingClientRect(), viewport = preview?.getBoundingClientRect();
    const probe = window.__FAST_FILE_ACCEPTANCE_PROBE__;
    if (!probe?.snapshot || !probe?.output) throw new Error('EVIDENCE: acceptance-only probe required');
    const id = block?.dataset.ffDiagram, output = id ? probe.output(id) : null;
    return { state: block?.dataset.diagramState, blockId: id,
      source: block?.querySelector('.ff-diagram-source')?.textContent,
      message: block?.querySelector('.ff-diagram-status')?.textContent,
      decoded: !!image?.complete && image.naturalWidth > 0 && image.naturalHeight > 0,
      visible: !!rect && !!viewport && rect.bottom > viewport.top && rect.top < viewport.bottom && getComputedStyle(block).visibility !== 'hidden',
      output: output ? { ...output, svg: undefined, labels: [...new DOMParser().parseFromString(output.svg, 'image/svg+xml').querySelectorAll('text')].map(node => node.textContent).join(' ') } : null,
      probe: probe.snapshot(), readable: document.querySelector('.ff-md-source pre')?.textContent.includes('Readable text'),
    };
  }, index);
}
async function navigate(label) { await (await outlineItem(label)).click(); }
async function waitState(index, state) {
  await browser.waitUntil(async () => (await observation(index)).state === state,
    { timeout: 20000, timeoutMsg: `AC46 block ${index + 1} did not reach ${state}` });
  return observation(index);
}
async function save(name, report) {
  const runId = process.env.FAST_FILE_ACCEPTANCE_RUN_ID ?? 'unscoped';
  await writeFile(path.join(results, `diagram-limits-${name}-${runId}.json`), JSON.stringify({ runId, phase: 'limits',
    fullAcVerdict: 'pending-all-required-subcases', ...report }, null, 2) + '\n');
}

describe('AC46 product entry: actual input/model limits and explicitly controlled output/worker faults', () => {
  before(emptySession);
  it('N27 AC-46 actual definitions/models and controlled SVG byte/node rejection stay block-local with real DOT recovery', async () => {
    await register(['MD-GRAPH-LIMITS']); await mdReady('Diagram limits AC46'); await outlineOpen();
    const report = { scope: 'actual native file→M2→M3→actual DOT, except two explicitly controlled SVG outputs', observations: [] };
    try {
      assert.equal((await browser.$$('.ff-md-diagram')).length, AC46_BLOCKS.length);
      for (const [index, item] of AC46_BLOCKS.entries()) {
        await navigate(item.title);
        const actual = await waitState(index, item.healthy ? 'ready' : 'error');
        report.observations.push({ id: item.id, evidence: item.evidence, actual });
        assert.equal(actual.readable, true);
        if (item.healthy) {
          assert.ok(actual.decoded && actual.visible && actual.output, `${item.id}: actual decoded/visible healthy DOT required`);
          assert.equal(actual.output.engine, 'dot'); assert.match(actual.output.labels, /Healthy/);
        } else {
          assert.match(actual.message, new RegExp(messages[item.expected]));
          assert.equal(actual.source, item.source + '\n'); assert.equal(actual.decoded, false); assert.equal(actual.output, null);
        }
        assert.ok(actual.probe.runs.every(run => run.active <= 1 && run.pending <= 20));
      }
      const faults = (await observation(11)).probe.diagramFaults;
      assert.equal(faults.activeInjectedWorkers, 0);
      assert.ok(faults.records.some(row => row.kind === 'controlled-svg-bytes' && row.rawSvgBytes > 2 * 1024 * 1024));
      assert.ok(faults.records.some(row => row.kind === 'controlled-svg-nodes' && row.suppliedSvgNodes > 10000));
      await oneVisibleReader();
    } catch (error) { report.failure = String(error); throw error; }
    finally { await save('N27', report); }
  });

  it('N28 AC-46 real controlled Worker starts, terminates at3s, then the same product block retries through actual DOT', async () => {
    await register(['MD-DOT-TIMEOUT']); await mdReady('DOT hard timeout AC46'); await outlineOpen();
    const report = { scope: 'controlled busy Worker; existing production renderDotWithWorker timeout/terminate; recovery is actual DOT', observations: [] };
    try {
      await navigate('Controlled worker stall');
      const failed = await waitState(0, 'error'); report.observations.push({ stage: 'timeout', actual: failed });
      assert.match(failed.message, /3 秒.*已终止/); assert.equal(failed.output, null); assert.equal(failed.decoded, false); assert.equal(failed.readable, true);
      const faults = failed.probe.diagramFaults, stalled = faults.records.find(row => row.kind === 'controlled-worker-stall');
      assert.ok(stalled, 'Actual fault record required');
      assert.ok(stalled.readyAt >= stalled.createdAt && stalled.postAt >= stalled.readyAt);
      assert.ok(stalled.computeStartedAt >= stalled.postAt && stalled.terminatedAt >= stalled.computeStartedAt);
      assert.equal(stalled.terminateCalls, 1); assert.equal(faults.activeInjectedWorkers, 0);
      assert.match(stalled.outcome, /DOT_HARD_TIMEOUT/);
      assert.ok(stalled.terminatedAt - stalled.postAt >= 2990 && stalled.terminatedAt - stalled.postAt < 6000, JSON.stringify(stalled));
      assert.equal(stalled.itemCount, 2); assert.equal(stalled.edgeCount, 1);
      const blocks = await browser.$$('.ff-md-diagram'); await blocks[0].$('button[aria-label*="重试图表"]').click();
      const recovered = await waitState(0, 'ready'); report.observations.push({ stage: 'real-dot-retry', actual: recovered });
      assert.ok(recovered.decoded && recovered.visible); assert.match(recovered.output.labels, /Timeout recovery/);
      assert.ok(recovered.probe.diagramFaults.records.some(row => row.kind === 'actual-dot-recovery' && row.outcome === 'actual-dot-success'));
      assert.equal(recovered.probe.diagramFaults.activeInjectedWorkers, 0);
      await navigate('Healthy after timeout'); const healthy = await waitState(1, 'ready');
      assert.ok(healthy.decoded && healthy.visible); report.observations.push({ stage: 'next-actual-dot', actual: healthy });
      await oneVisibleReader();
    } catch (error) { report.failure = String(error); throw error; }
    finally { await save('N28', report); }
  });

  it('N29 AC-05 AC-47 an actually computing old worker is cancelled during A to B to C and closing A', async () => {
    await emptySession();
    const registered = await register(['MD-DOT-TIMEOUT']);
    const oldId = registered.successes[0].document.id;
    await mdReady('DOT hard timeout AC46');
    await browser.waitUntil(() => browser.execute(() => {
      const state = window.__FAST_FILE_ACCEPTANCE_PROBE__.snapshot();
      return state.diagramFaults.activeInjectedWorkers === 1 && state.diagramFaults.records.some(row => row.computeStartedAt > 0 && !row.terminatedAt);
    }), { timeout: 5000, interval: 20, timeoutMsg: 'A must actually be computing before switching' });
    const before = await browser.execute(() => window.__FAST_FILE_ACCEPTANCE_PROBE__.snapshot());
    const b = await register(['MD-B']); await mdReady('Acceptance B');
    const c = await register(['MD-A']); await mdReady('Acceptance A');
    await browser.$(`[data-document-id="${oldId}"] .close-document`).click();
    await browser.waitUntil(() => browser.execute(id => document.querySelector('.doc-row.active')?.dataset.documentId === id
      && !document.querySelector('.ff-md-diagram') && document.querySelector('.document-error')?.hidden, c.successes[0].document.id));
    // Allow the old 3s deadline to pass; a late failure must not replace C.
    await browser.pause(3200);
    const after = await browser.execute(() => window.__FAST_FILE_ACCEPTANCE_PROBE__.snapshot());
    assert.equal(after.diagramFaults.activeInjectedWorkers, 0);
    assert.equal(after.outputs, 0); assert.equal(after.retainedBytes, 0);
    assert.equal(await browser.$('.doc-row.active').getAttribute('data-document-id'), c.successes[0].document.id);
    assert.equal(await browser.$(`[data-document-id="${oldId}"]`).isExisting(), false);
    await mdReady('Acceptance A'); await oneVisibleReader();
    await save('N29', { scope: 'actual native product switching; exact acceptance-only busy worker proves pending before user actions',
      before, after, b: b.successes[0].document.id, c: c.successes[0].document.id, closed: oldId });
  });
});
