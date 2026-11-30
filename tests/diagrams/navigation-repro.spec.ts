import { expect, test } from '@playwright/test';
import matrix from '../fixtures/diagrams/matrix.json' with { type: 'json' };

for (const sync of [true, false]) test(`real outline reaches the final sequence diagram with synchronization ${sync ? 'enabled' : 'disabled'}`, async ({ page }, info) => {
  await page.goto('/tests/diagrams/navigation-fixture.html');
  await page.waitForFunction(() => window.diagramNavigationFixture?.ready);
  await page.evaluate(enabled => window.diagramNavigationFixture.sync(enabled), sync);
  const stages: unknown[] = [];
  try {
    for (const [index, sample] of matrix.entries()) {
      // Only click the production AppShell outline. No scroll, pointer intent,
      // prioritize or DOM repositioning is injected into the document panes.
      await page.locator('.outline-item').getByText(sample.id, { exact: true }).click();
      await page.evaluate(() => window.diagramNavigationFixture.settled());
      stages.push({ label: sample.id, value: await page.evaluate(() => window.diagramNavigationFixture.snapshot()) });
      await expect(page.locator('.ff-md-diagram').nth(index), sample.id).toHaveAttribute('data-diagram-state', 'ready', { timeout: 5000 });
      const snapshot = await page.evaluate(() => window.diagramNavigationFixture.snapshot());
      expect(snapshot.blocks[index].visible, JSON.stringify(snapshot.blocks[index])).toBe(true);
      expect(snapshot.blocks[index].decoded).toBe(true);
    }
  } finally {
    stages.push({ label: 'final', value: await page.evaluate(() => window.diagramNavigationFixture.snapshot()) });
    const final = await page.evaluate(() => window.diagramNavigationFixture.snapshot());
    if (!final.blocks[23].decoded) {
      // Record whether prioritization ALONE can repair the failed navigation.
      // This occurs only after the original navigation assertion has failed;
      // it never changes its verdict or scrolls either pane.
      await page.evaluate(() => window.diagramNavigationFixture.prioritize(23));
      await page.evaluate(() => window.diagramNavigationFixture.settled());
      await expect.poll(async () => (await page.evaluate(() => window.diagramNavigationFixture.snapshot())).blocks[23].started).toBeGreaterThan(0);
      await expect.poll(async () => (await page.evaluate(() => window.diagramNavigationFixture.snapshot())).controller.active).toBe(0);
      stages.push({ label: 'diagnostic-prioritize-only', value: await page.evaluate(() => window.diagramNavigationFixture.snapshot()) });
    }
    await info.attach('outline-navigation-snapshots', { body: JSON.stringify(stages, null, 2), contentType: 'application/json' });
  }
});
