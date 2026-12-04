import assert from 'node:assert/strict';
import { originals } from './fixtures.mjs';
export const gateVersion = 'qf-preview-gate-v2';
export const minimumTitle = 'minimum CSS/sequence and active counterexamples cross the actual product pipeline';
export const fixtureTitle = id => `${id}: immutable complete original through product Host, modes, graphics, reload and release`;
export const fixtureScenarios = ['default-preview', 'source', 'split', 'headings', 'eof', 'reload', 'revision-update', 'clear-reopen', 'release', 'diagnostics', 'no-network'];
export const minimumScenarios = ['css-local', 'svg-href', 'details-manual', 'br-positive', 'active-rejections', 'source-map'];
export const diagramHashes = ['9f1aa8bc28204cfc6e31c133c26b75a0363ada03accd5b7ed4fcf6bc02994339', 'e92fcf159e8afd0e9877f342daadaef8891e272e67cdceb139d857553056f3da', '4d87ee9e0093d0e37a992e12651329c2d553ea6be3a1a330c9da3390acc6d132'];
const same = (actual, expected, message) => assert.deepEqual([...actual].sort(), [...expected].sort(), message);
const nonempty = v => assert.ok(typeof v === 'string' && v.length > 0, 'Missing execution binding');
const zero = v => assert.equal(v, 0);
const positive = v => assert.ok(Number.isFinite(v) && v > 0);
function payload(result) {
  const entries = result.attachments?.filter(a => a.name === 'preview-scenario-result' && a.contentType === 'application/json');
  assert.equal(entries?.length, 1, 'Missing/duplicate scenario witness');
  assert.equal(typeof entries[0].body, 'string', 'Missing inline scenario witness');
  return JSON.parse(Buffer.from(entries[0].body, 'base64').toString('utf8'));
}
/** A zero exit code is insufficient. This checks the complete observed matrix,
 * attempt outcomes, fresh execution binding and required per-document witnesses. */
export function validateBrowserReport(report, binding) {
  for (const key of ['executionId', 'nonce', 'sourceFingerprint', 'buildFingerprint', 'manifestSha256']) nonempty(binding[key]);
  assert.ok(report && typeof report === 'object', 'Missing Playwright report');
  same(report.config?.projects?.map(p => p.name) ?? [], ['chromium', 'webkit'], 'Missing browser project');
  assert.equal(report.errors?.length, 0, 'Playwright root errors');
  assert.equal(report.stats?.expected, 8, 'Exactly eight executed successes required');
  for (const key of ['unexpected', 'flaky', 'skipped']) zero(report.stats?.[key]);
  assert.ok(Date.parse(report.stats.startTime) >= Date.parse(binding.startedAt) - 1000, 'Stale browser report');
  const specs = [];
  function walk(suite) { specs.push(...(suite.specs ?? [])); for (const child of suite.suites ?? []) walk(child); }
  for (const suite of report.suites ?? []) walk(suite);
  const expected = new Set(['chromium', 'webkit'].flatMap(browser => [...originals.map(f => `${browser}:${f.id}`), `${browser}:minimum`]));
  const observed = new Set(); let diagrams = 0;
  for (const spec of specs) {
    assert.equal(spec.ok, true, 'Unsuccessful spec');
    assert.ok(Array.isArray(spec.tests) && spec.tests.length > 0, 'Empty spec');
    for (const test of spec.tests) {
      assert.equal(test.expectedStatus, 'passed'); assert.equal(test.status, 'expected');
      assert.ok(!(test.annotations ?? []).some(a => ['skip', 'fixme', 'fail'].includes(a.type)), 'Skipped/expected-failure spec');
      assert.equal(test.results?.length, 1, 'Retries/interrupted attempts cannot pass');
      const result = test.results[0]; assert.equal(result.status, 'passed'); assert.equal(result.retry, 0); assert.equal(result.errors?.length, 0);
      assert.ok(Date.parse(result.startTime) >= Date.parse(binding.startedAt) - 1000, 'Stale test attempt');
      const witness = payload(result);
      assert.equal(witness.schemaVersion, 1); assert.equal(witness.gateVersion, gateVersion);
      for (const key of ['executionId', 'nonce', 'sourceFingerprint', 'buildFingerprint', 'manifestSha256']) assert.equal(witness[key], binding[key], `Wrong ${key}`);
      assert.equal(witness.browser, test.projectName);
      const key = `${test.projectName}:${witness.id}`;
      assert.ok(expected.has(key) && !observed.has(key), 'Unknown/duplicate fixture-browser identity'); observed.add(key);
      if (witness.id === 'minimum') {
        assert.equal(spec.title, minimumTitle); same(witness.scenarios, minimumScenarios, 'Missing security scenario');
        same(witness.breaks, ['<br>', '<br/>', '<br />'], 'Missing passive break');
        assert.equal(witness.activeRejections, 8); assert.equal(witness.detailsManual, true); assert.equal(witness.sourceMapping, true);
        assert.equal(witness.svgReferences?.length, 6);
        for (const [i, expectedHref] of ['#modern', '#modern', '#legacy', null, null, '#modern'].entries()) {
          const svg = witness.svgReferences[i]; assert.equal(svg.href, expectedHref); assert.equal(svg.hrefCount, expectedHref ? 1 : 0); positive(svg.width); positive(svg.height); assert.equal(svg.xmlError, false);
        }
        zero(witness.released.urls); zero(witness.released.workers); zero(witness.released.iframes);
        continue;
      }
      const fixture = originals.find(f => f.id === witness.id); assert.ok(fixture);
      assert.equal(spec.title, fixtureTitle(fixture.id)); assert.equal(witness.fixtureSha256, fixture.sha256); same(witness.scenarios, fixtureScenarios, 'Missing lifecycle scenario');
      same(witness.modes?.map(m => m.mode) ?? [], ['preview', 'source', 'split']);
      for (const mode of witness.modes) { assert.equal(mode.sourceVisible, mode.mode !== 'preview'); assert.equal(mode.previewVisible, mode.mode !== 'source'); }
      assert.equal(witness.headings?.length, fixture.headings); assert.equal(new Set(witness.headings.map(h => h.id)).size, fixture.headings); assert.ok(witness.headings.every(h => h.visible === true && h.found === true));
      assert.equal(witness.eof, true); assert.equal(witness.diagnostics?.length, 0); assert.equal(witness.outbound?.length, 0); assert.equal(witness.pageErrors?.length, 0);
      for (const resource of ['urls', 'workers', 'iframes']) zero(witness.released[resource]);
      if (fixture.kind === 'markdown') {
        assert.equal(witness.diagrams?.length, 3);
        for (const [index, diagram] of witness.diagrams.entries()) {
          assert.equal(diagram.index, index + 1); assert.equal(diagram.sourceSha256, diagramHashes[index]); assert.equal(diagram.rendered, true); assert.equal(diagram.modal, true); assert.equal(diagram.sourceView, true); positive(diagram.width); positive(diagram.height); zero(diagram.active);
        }
        assert.equal(witness.passiveBreak, true); diagrams += 3;
      } else {
        same(witness.images?.map(image => image.mime) ?? [], fixture.id === 'PREVIEW-ARM-LITE' ? ['image/svg+xml', 'image/svg+xml', 'image/svg+xml', 'image/png', 'image/jpeg'] : []);
        for (const image of witness.images) { positive(image.width); positive(image.height); }
      }
    }
  }
  same(observed, expected, 'Missing browser/fixture/minimum execution'); assert.equal(diagrams, 6, 'Missing actual diagram execution');
  return { gateVersion, matrix: [...observed].sort(), diagrams, expected: expected.size, status: 'passed' };
}
