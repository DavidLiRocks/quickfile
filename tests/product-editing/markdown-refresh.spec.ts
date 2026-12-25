import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

const article = '.rw-preview-root > div:not([inert]) .qf-md-preview-content';
const content = ['# Start', 'Initial text.', ...Array.from({ length: 80 }, (_, i) =>
  `## Section ${i}\n\n${'Check **the result** from the file. '.repeat(12)}\n\n- [Back](#start)`), 'End here.'].join('\n\n');

async function openReport(page: Page, text = content) {
  await page.goto('/tests/product-editing/fixture.html?locale=en&watch-files&markdown-report');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(text => {
    const t = window.productTest, id = t.htmlPreviews.reportId;
    t.update(id, text);
    return t.open([id]);
  }, text);
  await expect(page.locator(article).locator('p').first()).toHaveText('Initial text.');
  await page.waitForFunction(() => window.productTest.watchedId() === window.productTest.htmlPreviews.reportId);
}

async function replace(page: Page, text: string) {
  const revision = await page.evaluate(text => {
    const t = window.productTest, before = t.buffer(t.htmlPreviews.reportId).revision;
    t.htmlPreviews.externalUpdate(text);
    return before;
  }, text);
  await page.waitForFunction(before => {
    const t = window.productTest, id = t.htmlPreviews.reportId;
    return t.buffer(id).revision > before && t.app().isInteractive(id, t.snapshot().generation);
  }, revision);
  expect(await page.evaluate(text => {
    const t = window.productTest, buffer = t.buffer(t.htmlPreviews.reportId);
    return buffer.text === text && !buffer.dirty && t.counts().commits === 0;
  }, text)).toBe(true);
  await expect(page.locator('.qf-md-preview-content')).toHaveCount(1);
}

test('external paragraph replacements keep the live anchor, renew search and retain working internal links', async ({ page }) => {
  await openReport(page);
  const body = page.locator(article), heading = body.getByRole('heading', { name: 'Section 40', exact: true });
  const retained = await heading.elementHandle();
  await heading.evaluate(node => node.scrollIntoView());
  const top = await heading.evaluate(node => node.getBoundingClientRect().top);
  const old = await page.evaluateHandle(() => window.productTest.app().editing!.getSearchTarget()!);
  const result = await old.evaluateHandle(target => target.search({ text: 'Initial text.', requestId: 'before', caseSensitive: true }));
  const revised = content.replace('Initial', 'Revised');
  await replace(page, revised);
  await expect(body.locator('p').first()).toHaveText('Revised text.');
  expect(await old.evaluate((target, match) => target.navigate(match, 0), result)).toMatchObject({ accepted: false });
  const grown = revised.replace('Revised', 'Extra words '.repeat(90));
  await replace(page, grown);
  expect(await retained!.evaluate(node => node.isConnected)).toBe(true);
  await expect.poll(async () => Math.abs(await heading.evaluate(node => node.getBoundingClientRect().top) - top)).toBeLessThan(2);
  const tail = grown.replace('End here.', 'New ending.');
  await replace(page, tail);
  expect(await page.evaluate(async () => {
    const t = window.productTest, target = t.app().editing!.getSearchTarget()!;
    const found = await target.search({ text: 'New ending.', requestId: 'after', caseSensitive: true });
    return [target.stamp.bufferRevision === t.buffer(t.htmlPreviews.reportId).revision, found.matches.length, (await target.navigate(found, 0)).accepted];
  })).toEqual([true, 1, true]);
  await expect(body.getByText('New ending.')).toBeInViewport();
  await body.getByRole('link').last().click();
  await expect(body.locator('h1')).toBeInViewport();
  await page.evaluate(() => window.productTest.open(['other']));
  await expect(page.locator(article)).toContainText('Second document.');
  expect(await retained!.evaluate(node => node.isConnected)).toBe(false);
});

test('repeated long document handoffs release the old preview and a partial rebuild on switch', async ({ page }) => {
  const paragraph = 'Verify the latest version. '.repeat(80);
  const original = ['# Start', 'Initial text.', ...Array<string>(512).fill(paragraph), 'End here.'].join('\n\n');
  await openReport(page, original);
  const body = page.locator(article);
  const retained = await body.elementHandle();
  const old = await page.evaluateHandle(() => window.productTest.app().editing!.getSearchTarget()!);
  const result = await old.evaluateHandle(target => target.search({ text: 'End here.', requestId: 'first', caseSensitive: true }));
  let latest = original;
  for (const prefix of ['Revised', 'Longer replacement', 'Final']) {
    latest = original.replace('Initial', prefix);
    await replace(page, latest);
    await expect(body.locator('p').first()).toHaveText(prefix + ' text.');
    await expect(body.locator('p').last()).toHaveText('End here.');
    expect(await retained!.evaluate(node => node.isConnected)).toBe(true);
  }
  expect(await old.evaluate((target, match) => target.navigate(match, 0), result)).toMatchObject({ accepted: false });
  // Switch at a mount batch boundary, before the structural change can commit.
  await page.evaluate(async text => {
    const t = window.productTest;
    const staged = new Promise<void>(resolve => {
      const observer = new MutationObserver(() => {
        const candidate = document.querySelector('.rw-preview-root > div[inert] .qf-md-preview-content');
        if (!candidate?.childElementCount) return;
        observer.disconnect();
        resolve();
      });
      observer.observe(document.querySelector('.rw-preview-root')!, { childList: true, subtree: true });
    });
    t.htmlPreviews.externalUpdate('# Rebuild\n\n' + text);
    await staged;
    await t.open([t.htmlPreviews.notesId]);
  }, latest);
  await expect(body).toContainText('Second document.');
  await expect(page.locator('.rw-preview-root > div[inert]')).toHaveCount(0);
  await expect(page.locator('.qf-md-preview-content')).toHaveCount(1);
  expect(await retained!.evaluate(node => node.isConnected)).toBe(false);
  await expect.poll(() => page.evaluate(() => window.productTest.resourceTokens().length)).toBe(1);
  expect(await page.evaluate(() => window.productTest.counts().commits)).toBe(0);
});

test('changes to resources or structure rebuild the entire preview with the new destinations', async ({ page }) => {
  await openReport(page);
  const body = page.locator(article);
  const previous = await body.elementHandle();
  const next = content.replace('#start)', '#section-40)').replace('Initial', 'Changed');
  await replace(page, next);
  expect(await previous!.evaluate(node => node.isConnected)).toBe(false);
  await body.getByRole('link').first().click();
  await expect(body.getByRole('heading', { name: 'Section 40', exact: true })).toBeInViewport();
  const changed = next.replace('End here.', '## New heading\n\n<script>window.untrusted = 1</script>\n\nEnd here.');
  await replace(page, changed);
  await expect(body.getByRole('heading', { name: 'New heading' })).toHaveCount(1);
  await expect(body.locator('script')).toHaveCount(0);
  expect(await page.evaluate(() => 'untrusted' in window)).toBe(false);
});

test('an external update after a paragraph refresh preserves the new baseline, draft and Undo', async ({ page }) => {
  await openReport(page);
  const revised = content.replace('Initial', 'Revised');
  await replace(page, revised);
  const version = await page.evaluate(() => {
    const t = window.productTest, id = t.htmlPreviews.reportId;
    const buffer = t.buffer(id);
    t.app().editing!.session.buffers.apply(id, { changes: { from: 0, insert: 'My draft\n' } });
    t.htmlPreviews.externalUpdate('Conflicting version');
    return buffer.baseVersion;
  });
  await page.waitForFunction(() => {
    const t = window.productTest;
    return t.app().editing!.diagnostics.list(t.htmlPreviews.reportId).some(d => d.code === 'EXTERNAL_CHANGED');
  });
  const result = await page.evaluate(() => {
    const t = window.productTest, id = t.htmlPreviews.reportId;
    const draft = t.buffer(id), undo = t.app().editing!.session.buffers.undo(id);
    return { draft, accepted: undo.accepted, after: t.buffer(id), writes: t.counts().commits };
  });
  expect(result.draft).toMatchObject({ text: 'My draft\n' + revised, dirty: true, baseVersion: version });
  expect(result.accepted).toBe(true);
  expect(result.after).toMatchObject({ text: revised, dirty: false, baseVersion: version });
  expect(result.writes).toBe(0);
});

test('a save after the file returns archives the adopted version and previewing it leaves disk untouched', async ({ page }) => {
  await openReport(page);
  await page.evaluate(() => {
    const t = window.productTest;
    t.failRead(t.htmlPreviews.reportId);
    t.htmlPreviews.externalUpdate('');
  });
  await page.waitForFunction(() => {
    const t = window.productTest;
    return t.app().editing!.diagnostics.list(t.htmlPreviews.reportId).some(d => d.code === 'FILE_MISSING');
  });
  await expect(page.locator(article).locator('p').first()).toHaveText('Initial text.');
  await page.evaluate(() => window.productTest.failRead(''));
  const revised = content.replace('Initial', 'Revised');
  await replace(page, revised);
  await page.evaluate(() => {
    const t = window.productTest;
    t.app().editing!.session.buffers.apply(t.htmlPreviews.reportId, { changes: { from: 0, insert: 'Saved edit\n' } });
    t.command('save');
  });
  await page.getByRole('button', { name: 'Version history', exact: true }).click();
  await page.getByRole('button', { name: /^Version .?1/ }).click();
  await page.waitForFunction(() => {
    const t = window.productTest;
    return t.buffer(t.htmlPreviews.reportId).dirty && t.app().isInteractive(t.htmlPreviews.reportId, t.snapshot().generation);
  });
  const restored = await page.evaluate(() => {
    const t = window.productTest, id = t.htmlPreviews.reportId;
    const preview = t.buffer(id).text;
    const disk = new TextDecoder().decode(new Uint8Array(t.disk(id)));
    const undo = t.app().editing!.session.buffers.undo(id);
    return { preview, disk, undo: undo.accepted, latest: t.buffer(id), writes: t.counts().commits };
  });
  const saved = 'Saved edit\n' + revised;
  expect(restored).toMatchObject({ preview: revised, disk: saved, undo: true, latest: { text: saved, dirty: false }, writes: 1 });
});
