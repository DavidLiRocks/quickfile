import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { release, version } from 'node:os';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const results = path.join(repo, 'tests/acceptance/results');
const baseline = JSON.parse(await readFile(path.join(results, 'baseline.json'), 'utf8'));
const htmlUnit = JSON.parse(await readFile(path.join(results, 'html-unit.json'), 'utf8'));
const browsers = [];
const reportNames = process.argv.slice(2);
for (const name of reportNames.length ? reportNames : ['browser.json']) {
  const report = JSON.parse(await readFile(path.join(results, name), 'utf8'));
  const projects = new Set(), files = new Set();
  const visit = suite => {
    if (suite.file) files.add(suite.file);
    for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) projects.add(test.projectName);
    for (const child of suite.suites ?? []) visit(child);
  };
  report.suites.forEach(visit);
  browsers.push({ report: `tests/acceptance/results/${name}`, projects: [...projects], files: [...files], stats: report.stats });
}
const hashes = {}, modifiedAfterComponentStart = [], sharedDependenciesChangedAfterComponentStart = [];
const componentStart = {};
for (const report of browsers) for (const file of report.files) {
  const format = file.split('/')[0]; componentStart[format] = Math.max(componentStart[format] ?? 0, Date.parse(report.stats.startTime));
}
async function walk(dir) {
  for (const entry of await readdir(path.join(repo, dir), { withFileTypes: true })) {
    const name = `${dir}/${entry.name}`;
    if (entry.isDirectory()) { if (!['results', 'generated', 'evidence'].includes(entry.name)) await walk(name); }
    else if (/\.(ts|mjs|json|html|css)$/.test(name)) {
      hashes[name] = createHash('sha256').update(await readFile(path.join(repo, name))).digest('hex');
      const format = name.match(/^(?:src\/renderers\/|src\/workers\/|tests\/)(markdown|pdf|html)(?:\/|\.)/)?.[1];
      if (format && componentStart[format] && (await stat(path.join(repo, name))).mtimeMs > componentStart[format]) modifiedAfterComponentStart.push(name);
      if (/^(src\/app\/renderer-host\.ts|src\/renderers\/contracts\.ts|src\/domain\/|src\/shared\/)/.test(name)
        && (await stat(path.join(repo, name))).mtimeMs > Math.min(...Object.values(componentStart))) sharedDependenciesChangedAfterComponentStart.push(name);
    }
  }
}
await walk('src'); await walk('tests');
const summary = {
  recordedAt: new Date().toISOString(), timezone: 'Asia/Shanghai',
  environment: { node: process.version, platform: process.platform, arch: process.arch, osRelease: release(), osVersion: version(), playwright: JSON.parse(await readFile(path.join(repo, 'node_modules/playwright/package.json'), 'utf8')).version },
  scope: 'M7 preparation checkpoint; no product WKWebView or release validation',
  logic: { startedAt: baseline.startedAt, tests: baseline.tests, harnessExit: baseline.harnessExit,
    unitExit: baseline.unitExit, changedDuringRun: baseline.changedDuringRun, raw: 'tests/acceptance/results/baseline.json' },
  htmlLogic: { total: htmlUnit.numTotalTests, passed: htmlUnit.numPassedTests, failed: htmlUnit.numFailedTests, raw: 'tests/acceptance/results/html-unit.json', scope: 'tests/html/**/*.test.ts; excludes preflight protocol already in baseline' },
  browsers, modifiedAfterComponentStart, sharedDependenciesChangedAfterComponentStart,
  componentEvidenceScope: 'Passing results apply to their run timestamps. Later shared Host changes require integration rerun; no final product verdict.',
  componentHashNote: 'Hashes captured at report time. mtime flags detect observed edits after each component run began; rerun affected paths when flags are present.',
  initialConfigurationFailure: { raw: 'tests/acceptance/results/browser-first-port-mismatch.json', actual: '44/46; two PDF assertions require port1434', disposition: 'Independent config fixed; corrected Markdown/PDF rerun recorded separately; no product defect assigned' },
  observedSourceChangesSinceLogicBaseline: Object.keys(baseline.inputs).filter(name => hashes[name] && hashes[name] !== baseline.inputs[name]),
  lockSha256AtLogicRun: baseline.lockSha256,
  lockSha256AtSummary: createHash('sha256').update(await readFile(path.join(repo, 'package-lock.json'))).digest('hex'),
  hashesAtSummary: hashes,
  finalProductAc: { total: 49, passed: 0, pending: 49 },
  native: 'not run; awaiting coordinator allocation after M1 driver work',
  releasePerformance: 'not measured; fresh release build and Q02/Q03 follow-up required',
};
await mkdir(path.join(repo, 'tests/acceptance/evidence'), { recursive: true });
await writeFile(path.join(repo, 'tests/acceptance/evidence/checkpoint-01.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ logic: summary.logic.tests, htmlLogic: summary.htmlLogic, browsers, modifiedAfterComponentStart, sharedDependenciesChangedAfterComponentStart, observedSourceChangesSinceLogicBaseline: summary.observedSourceChangesSinceLogicBaseline, finalProductAc: summary.finalProductAc }, null, 2));
