import { test } from 'node:test';
import assert from 'node:assert/strict';
import { originals } from './fixtures.mjs';
import { validateBrowserReport, gateVersion, fixtureTitle, minimumTitle, fixtureScenarios, minimumScenarios, diagramHashes } from './result-contract.mjs';
const binding = { executionId: 'this-run', nonce: 'fresh-unpredictable-nonce', sourceFingerprint: 'source', buildFingerprint: 'built', manifestSha256: 'manifest', startedAt: new Date().toISOString() };
function witness(fixture, browser) {
  if (!fixture) return { schemaVersion: 1, gateVersion, ...binding, browser, id: 'minimum', scenarios: minimumScenarios, breaks: ['<br>', '<br/>', '<br />'], activeRejections: 8, sourceMapping: true, detailsManual: true,
    svgReferences: ['#modern', '#modern', '#legacy', null, null, '#modern'].map(href => ({ href, hrefCount: href ? 1 : 0, width: 300, height: 150, xmlError: false })), released: { urls: 0, workers: 0, iframes: 0 } };
  return { schemaVersion: 1, gateVersion, ...binding, browser, id: fixture.id, fixtureSha256: fixture.sha256, scenarios: fixtureScenarios,
    modes: ['preview','source','split'].map(mode => ({ mode, sourceVisible: mode !== 'preview', previewVisible: mode !== 'source' })),
    headings: Array.from({length: fixture.headings}, (_, i) => ({ id: String(i), found: true, visible: true })), eof: true, diagnostics: [], outbound: [], pageErrors: [], released: { urls: 0, workers: 0, iframes: 0 },
    images: (fixture.id === 'PREVIEW-ARM-LITE' ? ['image/svg+xml','image/svg+xml','image/svg+xml','image/png','image/jpeg'] : []).map(mime => ({ mime, width: 300, height: 150 })),
    diagrams: fixture.kind === 'markdown' ? diagramHashes.map((sourceSha256, i) => ({ index: i+1, sourceSha256, rendered: true, modal: true, sourceView: true, active: 0, width: 400, height: 300 })) : [], passiveBreak: fixture.kind === 'markdown' };
}
function complete() {
  const specs = [];
  for (const browser of ['chromium','webkit']) for (const fixture of [...originals, null]) {
    const value = witness(fixture, browser);
    specs.push({ title: fixture ? fixtureTitle(fixture.id) : minimumTitle, ok: true, tests: [{ projectName: browser, expectedStatus: 'passed', status: 'expected', annotations: [], results: [{ status: 'passed', errors: [], retry: 0, startTime: binding.startedAt, attachments: [{ name: 'preview-scenario-result', contentType: 'application/json', body: Buffer.from(JSON.stringify(value)).toString('base64') }] }] }] });
  }
  return { config: { projects: [{ name: 'chromium' }, { name: 'webkit' }] }, stats: { expected: 8, skipped: 0, unexpected: 0, flaky: 0, startTime: binding.startedAt }, errors: [], suites: [{ specs }] };
}
function alterWitness(report, change) {
  const entry = report.suites[0].specs.find(spec => spec.title.startsWith('PREVIEW-CHATKIT')).tests[0].results[0].attachments[0];
  const value = JSON.parse(Buffer.from(entry.body,'base64').toString()); change(value); entry.body = Buffer.from(JSON.stringify(value)).toString('base64');
}
test('complete observed matrix and six real diagram identities pass', () => assert.equal(validateBrowserReport(complete(), binding).matrix.length, 8));
for (const status of ['skipped','interrupted','timedOut','failed']) test(`all ${status} and one ${status} cannot pass even with forged successful counters`, () => {
  for (const all of [true,false]) { const report = complete(); for (const spec of all ? report.suites[0].specs : report.suites[0].specs.slice(0,1)) spec.tests[0].results[0].status = status; assert.throws(() => validateBrowserReport(report,binding)); }
});
for (const [name, change] of [
  ['empty report', r => {r.suites = [];}],
  ['filtered fixture with forged stats', r => {r.suites[0].specs.splice(0,1);}],
  ['missing browser configuration', r => {r.config.projects.pop();}],
  ['filtered browser with both project names retained', r => {r.suites[0].specs = r.suites[0].specs.slice(0,4);}],
  ['missing attempts', r => {r.suites[0].specs[0].tests[0].results = [];}],
  ['retry/flaky', r => {r.suites[0].specs[0].tests[0].results.push(r.suites[0].specs[0].tests[0].results[0]);}],
  ['expected failure', r => {r.suites[0].specs[0].tests[0].expectedStatus = 'failed';}],
  ['stale report', r => {r.stats.startTime = '2000-01-01T00:00:00Z';}],
  ['missing witness', r => {r.suites[0].specs[0].tests[0].results[0].attachments = [];}],
  ['stale nonce witness', r => alterWitness(r,w=>{w.nonce='previous-run';})],
  ['wrong fixture SHA', r => alterWitness(r,w=>{w.fixtureSha256='forged';})],
  ['missing third diagram', r => alterWitness(r,w=>{w.diagrams.pop();})],
  ['wrong diagram source', r => alterWitness(r,w=>{w.diagrams[0].sourceSha256='other';})],
  ['missing modal scenario', r => alterWitness(r,w=>{w.diagrams[0].modal=false;})],
  ['missing lifecycle', r => alterWitness(r,w=>{w.scenarios=w.scenarios.slice(0,3);})],
  ['hidden heading', r => alterWitness(r,w=>{w.headings[0].visible=false;})],
  ['missing manifest binding', r => alterWitness(r,w=>{delete w.manifestSha256;})],
]) test(name, () => {const report=complete();change(report);assert.throws(()=>validateBrowserReport(report,binding));});
test('null/malformed reports fail closed',()=>{for(const report of [null,{}, {suites:[]}])assert.throws(()=>validateBrowserReport(report,binding));});
