import { expect, test } from '@playwright/test';
import { AC46_BLOCKS, AC46_LIMIT_CASES } from '../../src/testing/diagram-limit-inputs';
const probe = (page: import('@playwright/test').Page) => page.evaluate(() => window.__FAST_FILE_ACCEPTANCE_PROBE__.snapshot());
test.beforeEach(async ({ page }) => { await page.goto('/tests/diagrams/limits-fixture.html'); await page.waitForFunction(() => window.diagramLimitsFixture?.ready); });

test('AC46 actual product factories isolate real definition/model failures and explicitly controlled SVG byte/node faults', async ({ page }, info) => {
  await page.evaluate(() => window.diagramLimitsFixture.open('limits'));
  await expect(page.locator('.ff-md-diagram')).toHaveCount(12);
  const messages: Record<string, string> = { definition: '图表定义超出', model: '图表模型超出', svg: '图表输出超出' };
  for (const [index, item] of AC46_BLOCKS.entries()) {
    await page.locator('.outline-item').getByText(item.title, { exact: true }).click();
    const block = page.locator('.ff-md-diagram').nth(index);
    await expect(block).toHaveAttribute('data-diagram-state', item.healthy ? 'ready' : 'error');
    const output = await block.evaluate(block => window.__FAST_FILE_ACCEPTANCE_PROBE__.output((block as HTMLElement).dataset.ffDiagram!));
    if (item.healthy) {
      await expect(block.locator('img')).toBeInViewport(); expect(output?.engine).toBe('dot'); expect(output?.svg).toContain('Healthy');
      expect(await block.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    } else {
      await expect(block.locator('.ff-diagram-status')).toContainText(messages[item.expected]);
      await expect(block.locator('pre')).toHaveText(item.source + '\n'); expect(output).toBeNull(); await expect(block.locator('img')).toHaveCount(0);
    }
  }
  const before = await probe(page); expect(before.diagramFaults.activeInjectedWorkers).toBe(0);
  expect(before.diagramFaults.records.map(row => row.kind)).toEqual(['controlled-svg-bytes', 'controlled-svg-nodes']);
  expect(before.diagramFaults.records.every(row => row.evidence === 'controlled-fault-injection')).toBe(true);
  expect(new TextEncoder().encode(AC46_LIMIT_CASES[0].source).length).toBeGreaterThan(32768);
  await info.attach('actual-input-controlled-output-limits', { body: JSON.stringify(before), contentType: 'application/json' });
  await page.evaluate(() => window.diagramLimitsFixture.open('plain')); await expect(page.locator('.ff-md-preview h1')).toHaveText('Plain after limits');
  await expect.poll(async () => (await probe(page)).outputs).toBe(0); expect((await probe(page)).diagramFaults.records).toEqual([]);
});

test('AC46 actual busy Worker READY/POST/compute/terminate timing precedes same-block actual DOT retry and next healthy image', async ({ page }, info) => {
  await page.evaluate(() => window.diagramLimitsFixture.open('timeout'));
  const block = page.locator('.ff-md-diagram').first(); await expect(block).toHaveAttribute('data-diagram-state', 'error');
  await expect(block).toContainText('3 秒');
  const failed = await probe(page), row = failed.diagramFaults.records.find(row => row.kind === 'controlled-worker-stall')!;
  expect(row.evidence).toBe('controlled-fault-injection'); expect(row.readyAt).toBeGreaterThanOrEqual(row.createdAt);
  expect(row.postAt).toBeGreaterThanOrEqual(row.readyAt!); expect(row.computeStartedAt).toBeGreaterThanOrEqual(row.postAt!);
  expect(row.terminatedAt).toBeGreaterThanOrEqual(row.computeStartedAt!); expect(row.terminateCalls).toBe(1);
  expect(row.terminatedAt! - row.postAt!).toBeGreaterThanOrEqual(2990); expect(row.terminatedAt! - row.postAt!).toBeLessThan(6000);
  expect(row.outcome).toContain('DOT_HARD_TIMEOUT'); expect(failed.diagramFaults.activeInjectedWorkers).toBe(0);
  await block.getByRole('button', { name: /重试图表/ }).click(); await expect(block).toHaveAttribute('data-diagram-state', 'ready');
  await expect(block.locator('img')).toBeInViewport(); expect(await block.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const recovered = await probe(page); expect(recovered.diagramFaults.records.some(row => row.kind === 'actual-dot-recovery' && row.outcome === 'actual-dot-success')).toBe(true);
  const output = await block.evaluate(block => window.__FAST_FILE_ACCEPTANCE_PROBE__.output((block as HTMLElement).dataset.ffDiagram!));
  expect(output?.svg).toContain('Timeout recovery'); expect(output?.attempt).toBeGreaterThan(0);
  await page.locator('.outline-item').getByText('Healthy after timeout', { exact: true }).click();
  await expect(page.locator('.ff-md-diagram').nth(1)).toHaveAttribute('data-diagram-state', 'ready');
  await info.attach('actual-worker-termination-recovery', { body: JSON.stringify({ failed, recovered }), contentType: 'application/json' });
});

test('acceptance faults match only exact markers and aborting an actually started busy Worker clears its active count', async ({ page }) => {
  await page.evaluate(() => window.diagramLimitsFixture.open('timeout'));
  await expect.poll(async () => (await probe(page)).diagramFaults.records[0]?.computeStartedAt).toBeGreaterThan(0);
  expect((await probe(page)).diagramFaults.activeInjectedWorkers).toBe(1);
  await page.evaluate(() => window.diagramLimitsFixture.open('plain')); await expect(page.locator('.ff-md-preview h1')).toHaveText('Plain after limits');
  await expect.poll(async () => (await probe(page)).diagramFaults.activeInjectedWorkers).toBe(0);
  expect((await probe(page)).outputs).toBe(0);
  // Adding an ordinary DOT comment disables the exact marker match; this must
  // execute Graphviz, rather than treating arbitrary source as a fault selector.
  const result = await page.evaluate(async () => {
    const { createAcceptanceDiagramFaults } = await import('../../src/testing/acceptance-diagram-faults');
    const { AC46_SVG_BYTES_SOURCE } = await import('../../src/testing/diagram-limit-inputs');
    const faults = createAcceptanceDiagramFaults();
    const output = await faults.renderDot(`${AC46_SVG_BYTES_SOURCE}\n// ordinary DOT`, new AbortController().signal);
    return { nodes: output.svgNodes, state: faults.snapshot() };
  });
  expect(result.nodes).toBeGreaterThan(0); expect(result.nodes).toBeLessThan(10000); expect(result.state.records).toEqual([]);
});
