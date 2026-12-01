// Execute with the repository's tsx loader; imports the real production budget/parser.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'parse5';
import { assertHtmlLayout, HTML_LAYOUT_LIMITS } from '../../src/renderers/html/layout-budget.ts';
import { parseHtmlBytes } from '../../src/renderers/html/parser.ts';
import { repo, sha256 } from './common.mjs';

const [oldPath, newPath, reportPath] = process.argv.slice(2);
if (!oldPath || !newPath || !reportPath) throw new Error('Usage: tsx audit-html-fixture.mjs OLD_HTML NEW_HTML OUT_JSON');
const input = await readFile(newPath), historical = await readFile(oldPath), signal = new AbortController().signal;
const before = Object.fromEntries(await Promise.all(['src/renderers/html/layout-budget.ts', 'src/renderers/html/parser.ts'].map(async file => [file, sha256(await readFile(path.join(repo, file)))])));
let oldError = null;
try { assertHtmlLayout(parse(historical.toString('utf8')), signal); }
catch (cause) { oldError = String(cause.message ?? cause); }
assert.equal(oldError, 'HTML_LAYOUT_LIMIT', 'archived historical ordinary sample must reproduce the actual limit');
assert.equal(input.length, 102400); assert.equal(input.toString('utf8').split('\n').length, 1000);
const samples = [];
let resourceCalls = 0;
for (let i = 0; i < 21; i++) {
  const text = input.toString('utf8') + (i ? '\n'.repeat((i - 1) % 2 + 1) : '');
  assertHtmlLayout(parse(text), signal);
  const bytes = new TextEncoder().encode(text);
  const result = await parseHtmlBytes(bytes.buffer, async () => { resourceCalls++; throw new Error('ORDINARY_HTML_MUST_BE_SELF_CONTAINED'); }, signal);
  assert.deepEqual(result.diagnostics, []); assert.ok(result.html.includes('ordinary needle 中文 paragraph'));
  assert.ok(result.nodes < 20000); samples.push({ variant: i, bytes: bytes.length, status: 'passed', parsedNodes: result.nodes, anchors: result.anchors.length });
}
assert.equal(resourceCalls, 0);
const after = Object.fromEntries(await Promise.all(Object.keys(before).map(async file => [file, sha256(await readFile(path.join(repo, file)))])));
assert.deepEqual(after, before);
const report = { checkedAt: new Date().toISOString(), status: 'passed', scope: 'ordinary fixture suitability under real production HTML budget and sanitizer; no product timing or installed AC verdict',
  historical: { path: path.resolve(oldPath), bytes: historical.length, sha256: sha256(historical), error: oldError, suitability: 'failed; not a normal-input performance sample' },
  canonical: { path: path.resolve(newPath), bytes: input.length, lines: 1000, sha256: sha256(input), paragraphs: 993, resourceCalls, suitability: 'passed for ordinary HTML sample preparation' },
  limits: HTML_LAYOUT_LIMITS, before, after, changed: [], variants: samples };
await mkdir(path.dirname(path.resolve(reportPath)), { recursive: true }); await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, variants: samples.length }, null, 2));
