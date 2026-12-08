import { test, expect, type Page } from '@playwright/test';
import type { DocumentStore } from '../../src/app/document-store';
import type {} from './fixture';

const fixture = '/tests/product-editing/fixture.html?locale=en';
const leaveModule = /\/(?:src\/app\/leave-coordinator\.ts|assets\/leave-coordinator-[^/]+\.js)(?:\?.*)?$/;
const state = (page: Page) => page.evaluate(() => {
  const snapshot = window.productTest.snapshot();
  return { active: snapshot.activeDocumentId, listed: snapshot.documents.map(doc => doc.id),
    ...window.productTest.reselection() };
});

async function openFixture(page: Page) {
  await page.goto(fixture);
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(() => window.productTest.open(['plain', 'md']));
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
}

function reselect(page: Page) {
  return page.evaluateHandle(() => ({ done: window.productTest.reselect('other') }));
}

for (const outcome of ['import failure', 'navigation before import completes'] as const) {
  test(`reselect never opens the picker after ${outcome}`, async ({ page }) => {
    let finishImport!: () => void;
    const held = new Promise<void>(resolve => { finishImport = resolve; });
    let requests = 0;
    await page.route(leaveModule, async route => {
      requests++;
      await held;
      if (outcome === 'import failure') await route.abort('failed');
      else await route.continue();
    });
    await openFixture(page);
    expect(requests).toBe(0);
    const action = await reselect(page);
    try {
      await expect.poll(() => requests).toBe(1);
      expect((await state(page)).picked).toEqual([]);
      if (outcome !== 'import failure') await page.evaluate(() => window.productTest.app().activate('plain'));
    } finally {
      finishImport();
      await action.evaluate(action => action.done);
    }
    expect(await state(page)).toEqual({
      active: outcome === 'import failure' ? 'md' : 'plain', listed: ['plain', 'md'], picked: [], released: [],
    });
  });
}

test('reselect reclaims the picker registration when navigation wins during the picker', async ({ page }) => {
  await openFixture(page);
  await page.evaluate(() => window.productTest.holdReselect(true));
  const action = await reselect(page);
  await expect.poll(async () => (await state(page)).picked).toEqual(['md']);
  await page.evaluate(async () => {
    await window.productTest.app().activate('plain');
    window.productTest.holdReselect(false);
  });
  await action.evaluate(action => action.done);
  expect(await state(page)).toEqual({
    active: 'plain', listed: ['plain', 'md'], picked: ['md'],
    released: [{ id: 'other', registrationId: expect.any(String) }],
  });
});

test('reselect keeps the exact source draft when navigation wins during the leave decision', async ({ page }) => {
  await openFixture(page);
  const before = await page.evaluate(() => {
    window.productTest.app().editing!.session.buffers.apply('md', { changes: { from: 0, insert: 'Draft ' } });
    return window.productTest.buffer('md');
  });
  const action = await reselect(page);
  const discard = page.getByRole('dialog').getByRole('button', { name: 'Discard changes', exact: true });
  await expect(discard).toBeVisible();
  await page.evaluate(() => window.productTest.app().activate('plain'));
  await discard.click();
  await action.evaluate(action => action.done);
  expect(await page.evaluate(() => window.productTest.buffer('md'))).toEqual(before);
  expect(await state(page)).toEqual({
    active: 'plain', listed: ['plain', 'md'], picked: ['md'],
    released: [{ id: 'other', registrationId: expect.any(String) }],
  });
});

test('reselect vetoes the synchronous handoff if navigation changes at the commit boundary', async ({ page }) => {
  await openFixture(page);
  const before = await page.evaluate(() => {
    const app = window.productTest.app();
    const buffers = app.editing!.session.buffers;
    buffers.apply('md', { changes: { from: 0, insert: 'Draft ' } });
    const lifecycle = buffers.commitLifecycle.bind(buffers);
    buffers.commitLifecycle = (operations, commit, ...rest) => lifecycle(operations, () => {
      void app.activate('plain');
      return commit!();
    }, ...rest);
    return window.productTest.buffer('md');
  });
  const action = await reselect(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Discard changes', exact: true }).click();
  await action.evaluate(action => action.done);
  expect(await page.evaluate(() => window.productTest.buffer('md'))).toEqual(before);
  expect(await state(page)).toEqual({
    active: 'plain', listed: ['plain', 'md'], picked: ['md'],
    released: [{ id: 'other', registrationId: expect.any(String) }],
  });
});

test('reselect releases the new registration if synchronous pre-commit dispatch fails', async ({ page }) => {
  await openFixture(page);
  await page.evaluate(() => {
    const { store } = window.productTest.app() as unknown as { store: DocumentStore };
    const dispatch = store.dispatch.bind(store);
    store.dispatch = action => {
      if (action.type === 'RESELECT_MERGE') throw new Error('Synthetic pre-commit failure');
      return dispatch(action);
    };
  });
  const action = await reselect(page);
  await action.evaluate(action => action.done);
  expect(await page.evaluate(() => window.productTest.app().editing!.session.buffers.has('md'))).toBe(true);
  expect(await state(page)).toEqual({
    active: 'md', listed: ['plain', 'md'], picked: ['md'],
    released: [{ id: 'other', registrationId: expect.any(String) }],
  });
});
