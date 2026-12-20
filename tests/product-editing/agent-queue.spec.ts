import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

const composer = (page: Page) => page.getByRole('dialog', { name: /^Share with/ });
const tasks = (page: Page) => page.getByRole('dialog', { name: 'Agent tasks' });
const submitted = (page: Page) => page.evaluate(() => window.productTest.share.calls().submitted);
const disk = (page: Page, id: string) => page.evaluate(id => new TextDecoder().decode(new Uint8Array(window.productTest.disk(id))), id);

async function confirm(page: Page, target: string, message: string, action = 'Queue for Execution') {
  await page.getByRole('button', { name: 'Share with', exact: true }).click();
  await page.getByRole('menuitem', { name: target, exact: true }).click();
  await composer(page).getByRole('textbox', { name: 'Message' }).fill(message);
  await composer(page).getByRole('button', { name: action }).click();
  await composer(page).getByRole('button', { name: 'Close', exact: true }).click();
}
async function openTasks(page: Page) {
  await page.getByRole('button', { name: 'Agent tasks', exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?agent-queue&share=enabled&locale=en');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(() => window.productTest.open(['md']));
});

test('hides Agent tasks when sharing is off and keeps the original receipt on re-enable', async ({ page }) => {
  await page.evaluate(() => window.productTest.share.result('transport-error'));
  await confirm(page, 'Fixture Agent', 'keep receipt');
  await expect.poll(() => submitted(page)).toHaveLength(1);
  await page.evaluate(() => window.productTest.share.setEnabled(false));
  await expect(page.locator('.share-trigger, .agent-tasks-trigger, .agent-tasks-notice')).toHaveCount(0);
  await page.evaluate(() => window.productTest.share.setEnabled(true));
  await openTasks(page);
  await expect(tasks(page).getByRole('button', { name: 'Check Status' })).toBeVisible();
  expect(await submitted(page)).toHaveLength(1);
});

test('holds the same file through an unknown save, refreshes preview, and gives the next Agent the committed input', async ({ page }) => {
  await page.evaluate(() => {
    window.productTest.share.result('transport-error');
    window.productTest.share.output('first-result', '# Updated by first Agent\r\n');
    window.productTest.loseCommitResult(true);
  });
  await confirm(page, 'Fixture Agent', 'first');
  await confirm(page, 'Fixture Draft Agent', '  second\n  instruction', 'Queue Conversation Draft');
  await expect.poll(() => submitted(page)).toHaveLength(1);

  await page.evaluate(async () => {
    await window.productTest.open(['other']);
    window.productTest.share.result({ state: 'execution-failed' });
  });
  await confirm(page, 'Fixture Agent', 'independent');
  await expect.poll(() => submitted(page)).toHaveLength(2);

  await page.evaluate(() => {
    window.productTest.share.receipt({ state: 'finished', resultToken: 'first-result', reply: 'First response' });
    window.productTest.share.result({ state: 'draft-opened', resultToken: 'second-result' });
  });
  await openTasks(page);
  const first = tasks(page).getByRole('listitem').nth(0);
  await first.getByRole('button', { name: 'Check Status' }).click();
  await expect(first).toContainText('QuickFile couldn’t confirm whether the result was saved.');
  expect(await submitted(page)).toHaveLength(2);
  expect(await page.evaluate(() => window.productTest.share.releasedResults())).toEqual([]);
  expect(await disk(page, 'md')).toBe('# Updated by first Agent\r\n');
  await page.evaluate(() => window.productTest.loseCommitResult(false));
  await first.getByRole('button', { name: 'Check Save Status' }).click();
  await expect(first).toContainText('Agent result saved.');
  await expect(first).toContainText('First response');
  await expect.poll(() => submitted(page)).toHaveLength(3);
  expect((await submitted(page)).map(task => task.message)).toEqual(['first', 'independent', '  second\n  instruction']);
  expect(await page.evaluate(() => window.productTest.share.queueInputs())).toEqual([
    '# Alpha\n\nOriginal text.\n', '# Other\n\nSecond document.\n', '# Updated by first Agent\r\n',
  ]);
  const second = tasks(page).getByRole('listitem').nth(1);
  await second.getByRole('button', { name: 'Import Result' }).click();
  await expect(second).toContainText('The agent’s result isn’t ready yet.');
  await page.evaluate(() => window.productTest.share.output('second-result', '# Imported from draft\n'));
  await second.getByRole('button', { name: 'Import Result' }).click();
  await expect(second).toContainText('Agent result saved.');
  expect(await page.evaluate(() => window.productTest.share.releasedResults())).toEqual(['first-result', 'second-result']);
  await tasks(page).getByRole('button', { name: 'Close', exact: true }).click();
  await page.evaluate(() => window.productTest.open(['md']));
  await expect(page.locator('.reader-area')).toContainText('Imported from draft');
});

test('retains Agent output when source changes and releases the lane only on explicit discard', async ({ page }, testInfo) => {
  await page.evaluate(() => {
    window.productTest.share.result('transport-error');
    window.productTest.share.output('conflict-result', '# Unapplied output\n');
  });
  await confirm(page, 'Fixture Agent', 'first');
  await confirm(page, 'Fixture Draft Agent', 'second', 'Queue Conversation Draft');
  await page.evaluate(() => {
    window.productTest.update('md', '# Changed outside QuickFile\n');
    window.productTest.share.receipt({ state: 'finished', resultToken: 'conflict-result' });
    window.productTest.share.result({ state: 'draft-opened', resultToken: 'pending-draft' });
  });
  await openTasks(page);
  const first = tasks(page).getByRole('listitem').nth(0);
  await first.getByRole('button', { name: 'Check Status' }).click();
  await expect(first).toContainText('The original file changed or was reopened.');
  const output = first.getByText('View or Copy Output', { exact: true });
  await output.click();
  await expect(first.getByRole('textbox')).toHaveValue('# Unapplied output\n');
  expect(await disk(page, 'md')).toBe('# Changed outside QuickFile\n');
  expect(await submitted(page)).toHaveLength(1);
  await page.screenshot({ path: testInfo.outputPath('agent-queue-conflict.png') });
  await first.getByRole('button', { name: 'Discard Result' }).click();
  await expect.poll(() => submitted(page)).toHaveLength(2);
  expect((await page.evaluate(() => window.productTest.share.queueInputs())).at(-1)).toBe('# Changed outside QuickFile\n');
  const second = tasks(page).getByRole('listitem').nth(1);
  await second.getByRole('button', { name: 'Cancel Task' }).click();
  expect(await page.evaluate(() => window.productTest.share.releasedResults())).toEqual(['conflict-result', 'pending-draft']);
});

test('holds output while the editor has a draft and retries the same output once the draft is undone', async ({ page }) => {
  await page.evaluate(() => { window.productTest.share.result('transport-error'); });
  await confirm(page, 'Fixture Agent', 'inspect');
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await page.locator('.rw-source .cm-content').fill('Unsaved draft');
  await page.evaluate(() => {
    window.productTest.share.receipt({ state: 'finished', resultToken: 'protected-output' });
    window.productTest.share.output('protected-output', '\uFEFF# Agent output\r\n');
  });
  await openTasks(page);
  const task = tasks(page).getByRole('listitem');
  await task.getByRole('button', { name: 'Check Status' }).click();
  await expect(task).toContainText('The file has unsaved changes.');
  expect(await disk(page, 'md')).toBe('# Alpha\n\nOriginal text.\n');
  await tasks(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('.rw-source .cm-content')).toHaveText('Unsaved draft');
  await page.locator('.rw-source .cm-content').focus();
  await page.keyboard.press('Meta+z');
  await expect(page.locator('.rw-source .cm-content')).toContainText('Original text.');
  await openTasks(page);
  await task.getByRole('button', { name: 'Try Again' }).click();
  await expect(task).toContainText('Agent result saved.');
  expect(await page.evaluate(() => window.productTest.disk('md').slice(0, 3))).toEqual([239, 187, 191]);
  expect(await disk(page, 'md')).toBe('# Agent output\r\n');
  expect(await submitted(page)).toHaveLength(1);
});

test('opens the same saved Codex conversation only after the user requests it', async ({ page }) => {
  const codexThreadId = '01910000-1234-7abc-9def-0123456789ab';
  await page.evaluate(threadId => {
    window.productTest.share.codex();
    window.productTest.share.result({ state: 'finished', reply: 'Done', codexThreadId: threadId });
  }, codexThreadId);
  await confirm(page, 'Codex', 'example');
  await openTasks(page);
  const task = tasks(page).getByRole('listitem').first();
  await expect(task).toContainText('Task completed.');
  expect(await page.evaluate(() => window.productTest.share.openedCodexChats())).toEqual([]);
  await task.getByRole('button', { name: 'Open in Codex' }).click();
  expect(await page.evaluate(() => window.productTest.share.openedCodexChats())).toEqual([codexThreadId]);
  expect(await submitted(page)).toHaveLength(1);
});

test('keeps a tokenless draft active until a result file is chosen', async ({ page }) => {
  await page.evaluate(() => { window.productTest.share.result({ state: 'draft-opened' }); });
  await confirm(page, 'Fixture Draft Agent', 'first', 'Queue Conversation Draft');
  await confirm(page, 'Fixture Draft Agent', 'second', 'Queue Conversation Draft');
  await openTasks(page);
  const first = tasks(page).getByRole('listitem').first();
  await expect(first).toContainText('Choose the result file to import.');
  expect(await submitted(page)).toHaveLength(1);
  await first.locator('input[type=file]').setInputFiles({ name: 'result.md', mimeType: 'text/markdown', buffer: Buffer.from('# Chosen output') });
  await expect(first).toContainText('Agent result saved.');
  await expect.poll(() => submitted(page)).toHaveLength(2);
  expect(await disk(page, 'md')).toBe('# Chosen output');
});

test('deduplicates confirmation and preserves the result across a new registration of the same path', async ({ page }) => {
  await page.evaluate(() => {
    window.productTest.share.holdSubmit();
    window.productTest.share.result('transport-error');
    window.productTest.share.output('prior-output', '# Prior result');
    window.productTest.share.receipt({ state: 'finished', resultToken: 'prior-output' });
  });
  await page.getByRole('button', { name: 'Share with', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Fixture Agent', exact: true }).click();
  const confirmButton = composer(page).getByRole('button', { name: 'Queue for Execution' });
  await confirmButton.evaluate(button => {
    button.dispatchEvent(new MouseEvent('click'));
    button.dispatchEvent(new MouseEvent('click'));
  });
  await expect.poll(() => submitted(page)).toHaveLength(1);
  await composer(page).getByRole('button', { name: 'Close', exact: true }).click();
  await page.evaluate(async () => {
    await window.productTest.repeat('md');
    window.productTest.share.releaseSubmit();
  });
  await confirm(page, 'Fixture Draft Agent', 'new registration', 'Queue Conversation Draft');
  await page.evaluate(() => window.productTest.share.result({ state: 'draft-opened' }));
  await openTasks(page);
  const prior = tasks(page).getByRole('listitem').first();
  await prior.getByRole('button', { name: 'Check Status' }).click();
  await expect(prior).toContainText('The original file changed or was reopened.');
  expect(await submitted(page)).toHaveLength(1);
  await prior.getByRole('button', { name: 'Discard Result' }).click();
  await expect.poll(() => submitted(page)).toHaveLength(2);
  expect(await disk(page, 'md')).toBe('# Alpha\n\nOriginal text.\n');
});
