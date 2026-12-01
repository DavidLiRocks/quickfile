import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { initialized, register, mdReady, results, sessionFile } from './native-helpers.mjs';
describe('Actual dedicated app corrupt-session recovery', () => {
  it('N20 AC-26 malformed/schema/half-write session starts usable and preserves corrupt backup bytes', async () => {
    const expected = JSON.parse(await readFile(path.join(results, 'session-boundary-expected.json'), 'utf8'));
    assert.equal(expected.session, sessionFile); await initialized();
    assert.equal((await browser.$$('.doc-row')).length, 0);
    assert.equal(await browser.$('.empty-state').isDisplayed(), true);
    assert.match(await browser.$('.notice').getText(), /会话|恢复|备份/);
    const files = (await readdir(path.dirname(sessionFile))).filter(name => /^session-v1\.corrupt-.*\.json$/.test(name));
    let matched = false;
    for (const name of files) if (createHash('sha256').update(await readFile(path.join(path.dirname(sessionFile), name))).digest('hex') === expected.sha256) matched = true;
    assert.equal(matched, true, 'Exact damaged bytes must survive in an independent native backup');
    await register(['MD-A']); await mdReady('Acceptance A');
  });
});
