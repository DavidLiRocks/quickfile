import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { coverage, evidence } from './coverage.mjs';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const spec = await readFile(path.join(repo, 'docs/specs/0.1/acceptance.md'), 'utf8');
assert.equal(coverage.length, 49);
assert.equal(new Set(coverage.map(item => item.ac)).size, 49);
for (let i = 0; i < 49; i++) {
  const item = coverage[i]; assert.equal(item.ac, `AC-${String(i + 1).padStart(2, '0')}`);
  assert.ok(spec.includes(item.ac)); assert.equal(item.finalProductStatus, 'pending');
  for (const key of item.existing) assert.ok(evidence[key], `Unknown evidence ${key}`);
  assert.ok(item.remaining.length > 20);
}
for (const item of Object.values(evidence)) for (const file of item.files) await access(path.join(repo, file));
const native = (await Promise.all(['md', 'formats', 'session', 'diagrams', 'boundaries', 'theme', 'appearance', 'session-corrupt', 'reading', 'extensions', 'recovery'].map(name => readFile(new URL(`${name}.native.spec.mjs`, import.meta.url), 'utf8')))).join('\n');
for (const item of coverage) for (const id of item.prepared) {
  assert.ok(id === 'STATIC' || native.includes(id + ' '), `Prepared case ${id} missing`);
}
let review = null;
try { review = JSON.parse(await readFile(new URL('evidence/ac-review.json', import.meta.url), 'utf8')); }
catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
if (review) {
  assert.equal(review.acceptance.length, 49); assert.equal(new Set(review.acceptance.map(row => row.ac)).size, 49);
  for (const item of coverage) {
    const row = review.acceptance.find(row => row.ac === item.ac);
    assert.ok(['passed', 'pending', 'failed'].includes(row?.verdict)); assert.ok(row.evidence.length);
    if (row.verdict === 'failed') {
      assert.ok(row.failedConditions?.length, `${row.ac} needs observed failed conditions`);
      for (const failure of row.failedConditions) for (const key of ['condition', 'actual', 'source']) assert.ok(failure[key]?.length);
    }
    for (const id of row.evidence) assert.ok(review.sources[id], `Missing review source ${id}`);
    if (row.verdict === 'passed') assert.equal(row.remaining, ''); else assert.ok(row.remaining.length);
  }
  for (const verdict of ['passed', 'pending', 'failed']) assert.equal(review.summary[verdict], review.acceptance.filter(row => row.verdict === verdict).length);
  assert.equal(review.summary.passed + review.summary.pending + review.summary.failed, 49);
}
console.log(`49/49 AC mappings present; ${review ? `${review.acceptance.filter(row => row.verdict === 'passed').length} passed, ${review.acceptance.filter(row => row.verdict === 'pending').length} pending, ${review.acceptance.filter(row => row.verdict === 'failed').length} failed by explicit whole-AC review` : 'no whole-AC review loaded'}.`);
if (process.argv.includes('--table')) {
  if (review) {
    console.log('| AC | 当前结论 | 证据ID | 原文复核/剩余 |\n| --- | --- | --- | --- |');
    for (const row of review.acceptance) console.log(`| ${row.ac} | ${row.verdict} | ${row.evidence.join(', ')} | ${row.remaining || row.assessment} |`);
  } else {
    console.log('| AC | 历史已有证据 | 历史准备 | 原始准备差额 |\n| --- | --- | --- | --- |');
    for (const item of coverage) console.log(`| ${item.ac} | ${item.existing.join(', ')} | ${item.prepared.join(', ') || '人工/下一轮'} | ${item.remaining} |`);
  }
}
