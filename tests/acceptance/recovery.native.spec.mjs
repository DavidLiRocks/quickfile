import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRecoveryInputs } from './recovery-inputs.mjs';
import { activate, disk, emptySession, initialized, invoke, normalExit, oneVisibleReader, results, scroll, tops } from './native-helpers.mjs';
const restore = process.env.FAST_FILE_ACCEPTANCE_PHASE === 'recovery-restore';
const expectedFile = path.join(results, 'recovery-expected.json');
describe(`Actual controlled missing/moved/permission recovery (${restore ? 'restore' : 'create'})`, () => {
  if (!restore) it('N25 AC-23 AC-24 prepare four actual references and pinned failed-source candidate; normal close before controlled filesystem changes', async () => {
    await emptySession(); const inputs = await createRecoveryInputs();
    const names = ['healthy', 'deleted', 'moved', 'revoked'];
    const batch = await invoke('native_test_register', { paths: names.map(name => inputs.files[name].file) });
    assert.equal(batch.successes.length, 4);
    const ids = Object.fromEntries(names.map((name, i) => [name, batch.successes[i].document.id]));
    await activate(ids.healthy, 'Recovery healthy'); await scroll('source', 480);
    const healthyPosition = await tops();
    await activate(ids.deleted, 'Recovery deleted'); await scroll('source', 900);
    await browser.$(`[data-document-id="${ids.deleted}"] .doc-action`).click();
    const snapshot = await disk(value => value.documents.length === 4 && value.activeDocumentId === ids.deleted
      && value.documents.find(doc => doc.id === ids.deleted)?.pinnedAt !== null);
    await writeFile(expectedFile, JSON.stringify({ inputs, ids, snapshot, healthyPosition,
      cuaReselect: { sourceId: ids.deleted, alreadyOpenTargetId: ids.healthy, targetFile: inputs.files.healthy.file,
        requiredAction: 'After restore phase, trusted system picker reselect deleted error entry to healthy.md; verify single merged entry, retained pin and specified state/active handling. This setup does not claim reselect executed.' } }, null, 2));
    await normalExit();
  });
  else it('N26 AC-23 deleted/moved/revoked references retain actionable failures; close remains usable and healthy reader survives; reselect merge pending CUA', async () => {
    const expected = JSON.parse(await readFile(expectedFile, 'utf8'));
    const mutation = JSON.parse(await readFile(path.join(results, 'recovery-mutation.json'), 'utf8'));
    assert.equal(mutation.root, expected.inputs.root); assert.equal(mutation.revoked.actualOpenDenied, true);
    await initialized(); assert.equal((await browser.$$('.doc-row')).length, 4);
    assert.equal(await browser.$('.doc-row.active').getAttribute('data-document-id'), expected.ids.deleted);
    const report = { runId: process.env.FAST_FILE_ACCEPTANCE_RUN_ID, phase: 'recovery-restore', caseId: 'N26',
      mutation, failures: [], reselectMerge: 'pending-root-CUA', fullAcVerdict: 'pending-all-required-subcases' };
    try {
      for (const name of ['deleted', 'moved', 'revoked']) {
        await activate(expected.ids[name]); await browser.$('.document-error').waitForDisplayed({ timeout: 20000 });
        assert.equal(await browser.$('.doc-row.active').getAttribute('data-document-id'), expected.ids[name]);
        for (const label of ['重试', '重新选择文件', '关闭文档']) assert.equal(await browser.$('.document-error').$(`button=${label}`).isExisting(), true);
        report.failures.push({ name, id: expected.ids[name], message: await browser.$('.document-error').getText() });
        await activate(expected.ids.healthy, 'Recovery healthy'); await oneVisibleReader();
      }
      await activate(expected.ids.moved); await browser.$('.document-error').waitForDisplayed();
      await browser.$('.document-error').$('button=关闭文档').click();
      await browser.waitUntil(async () => (await browser.$$('.doc-row')).length === 3);
      assert.equal(await browser.$(`[data-document-id="${expected.ids.moved}"]`).isExisting(), false);
      await activate(expected.ids.healthy, 'Recovery healthy'); await oneVisibleReader();
      assert.ok(Math.abs((await tops()).source - expected.healthyPosition.source) <= 32, 'Healthy reference retains its own source position after failed references');
      assert.equal(await browser.$(`[data-document-id="${expected.ids.deleted}"] .doc-action`).getAttribute('aria-pressed'), 'true');
      // Leave the pinned deleted source and existing healthy target available
      // for root's OS-trusted reselect/merge. Do not synthesize a native picker.
      await disk(value => value.documents.length === 3 && !value.documents.some(doc => doc.id === expected.ids.moved));
      await normalExit();
    } catch (cause) { report.failure = String(cause); throw cause; }
    finally { await writeFile(path.join(results, `recovery-observations-${process.env.FAST_FILE_ACCEPTANCE_RUN_ID}.json`), JSON.stringify(report, null, 2) + '\n'); }
  });
});
