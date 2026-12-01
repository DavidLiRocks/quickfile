import { build } from 'vite';
import { readFile, readdir, writeFile, mkdir, stat, cp, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { samples, benchmarkSample } from './samples.ts';

const hash = value => createHash('sha256').update(value).digest('hex');
const lockBytes = await readFile('package-lock.json'), lock = JSON.parse(lockBytes);
const previous = JSON.parse(execFileSync('git', ['show', 'HEAD:package-lock.json'], { encoding: 'utf8' }));
async function walk(directory) {
  return (await Promise.all((await readdir(directory)).map(async name => { const file = path.join(directory, name); return (await stat(file)).isDirectory() ? walk(file) : [file]; }))).flat().sort();
}
const dependencies = [];
for (const [directory, metadata] of Object.entries(lock.packages)) {
  if (!directory || metadata.dev) continue;
  const changed = metadata.version !== previous.packages[directory]?.version;
  if (!changed && !/^node_modules\/(?:@codemirror\/|@lezer\/|@astral-sh\/|@wasm-fmt\/|prettier$|saxes$|xmlchars$|crelt$|style-mod$|w3c-keyname$|parse5$|entities$)/.test(directory)) continue;
  const pkg = JSON.parse(await readFile(`${directory}/package.json`, 'utf8'));
  const licenses = [];
  for (const name of (await readdir(directory)).filter(name => /^(?:license|licence|copying|notice)(?:[._-]|$)/i.test(name))) {
    if (!(await stat(`${directory}/${name}`)).isFile()) continue;
    const text = await readFile(`${directory}/${name}`, 'utf8'); licenses.push({ name, sha256: hash(text), text });
  }
  dependencies.push({ name: pkg.name, version: pkg.version, license: pkg.license ?? metadata.license, integrity: metadata.integrity, changedFromBaseline: changed, licenses });
}
const embeddedLicenses = await Promise.all((await walk('src/formatters/licenses')).map(async file => ({ file, text: await readFile(file, 'utf8') })));
const provenance = {
  ruff: { npm: '@astral-sh/ruff-wasm-web@0.17.6', targetPython: '3.13', upstream: 'https://github.com/astral-sh/ruff', artifact: 'npm prebuilt WASM; not locally rebuilt' },
  gofmt: { npm: '@wasm-fmt/gofmt@0.7.3', upstreamTag: 'v0.7.3', upstreamCommit: '8bc25083fcd29d64c8b9575634aa9f99fa4efc26', declaredGo: '1.25.5', tinygo: '0.40.1', build: 'tinygo build -o=gofmt.wasm -target=wasm-unknown -no-debug ./src/lib.go', implementation: 'go/format.Source', artifact: 'npm prebuilt WASM; upstream workflow/compiler versions recorded, not locally rebuilt' },
};
await mkdir('tests/formatters/fixtures', { recursive: true });
const extensions = { json: 'json', xml: 'xml', javascript: 'js', jsx: 'jsx', typescript: 'ts', tsx: 'tsx', css: 'css', python: 'py', go: 'go', html: 'html' };
const fixtures = [];
for (const [language, text] of Object.entries(samples)) {
  // These are data, not build inputs or executable tests. Keep the language in the name.
  await rm(`tests/formatters/fixtures/sample.${extensions[language]}`, { force: true });
  const file = `tests/formatters/fixtures/sample.${extensions[language]}.input`;
  await writeFile(file, text); fixtures.push({ file, language, encoding: 'UTF-8', bytes: Buffer.byteLength(text), lines: text.split(/\r\n|\r|\n/).length, sha256: hash(text), expected: 'format + highlight + idempotence; never execute' });
}
for (const [name, text, expected] of [
  ['mixed-eol.txt', '\uFEFF一\r\n二\n三\r末行\t😀', 'exact byte round-trip; tie uses LF for inserted lines'],
  ['external-entity.xml', '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>', 'reject DTD without resolving entity'],
  ['invalid.json', '{"n":01,}', 'strict JSON syntax error'],
]) {
  const file = `tests/formatters/fixtures/${name}`; await writeFile(file, text); fixtures.push({ file, encoding: 'UTF-8', bytes: Buffer.byteLength(text), lines: text.split(/\r\n|\r|\n/).length, sha256: hash(text), expected });
}
const benchmarks = Object.keys(samples).map(language => { const text = benchmarkSample(language); return { language, generator: 'tests/editor/samples.ts#benchmarkSample', bytes: Buffer.byteLength(text), lines: text.split('\n').length, sha256: hash(text) }; });
await writeFile('tests/formatters/fixtures/manifest.json', JSON.stringify({ provenance, fixtures, benchmarks }, null, 2) + '\n');
const notices = { dependencies, provenance, embeddedLicenses, scope: 'Locked npm formatter/editor/parser graph plus Go/TinyGo/LLVM license notices. Prebuilt Ruff WASM transitive Rust SBOM/build reproduction remains a final release audit.' };
await writeFile('tests/formatters/dependencies.json', JSON.stringify(notices, null, 2) + '\n');

for (const required of ['public/runtime/diagram-runner.js', 'public/runtime/html-product-bridge.js', 'public/pdf/wasm']) await stat(required);
await build({ configFile: 'tests/editor/vite.config.ts', mode: 'baseline' });
await build({ configFile: 'tests/editor/vite.config.ts', mode: 'distribution' });
await writeFile('test-results/m02-distribution/formatter-third-party-notices.json', JSON.stringify(notices, null, 2) + '\n');
await cp('src/formatters/licenses', 'test-results/m02-distribution/formatter-licenses', { recursive: true });
async function measure(root) {
  const files = await Promise.all((await walk(root)).map(async file => { const bytes = await readFile(file); return { path: path.relative(root, file), bytes: bytes.length, gzipBytes: gzipSync(bytes, { level: 9 }).length, sha256: hash(bytes) }; }));
  const graph = JSON.parse(await readFile(`${root}/.vite/manifest.json`, 'utf8'));
  function eager(key, found = new Set()) { const chunk = graph[key]; if (!chunk || found.has(chunk.file)) return found; found.add(chunk.file); for (const dependency of chunk.imports ?? []) eager(dependency, found); return found; }
  const shell = eager('index.html'), editor = eager('tests/editor/fixture.html');
  return { bytes: files.reduce((n, f) => n + f.bytes, 0), gzipBytes: files.reduce((n, f) => n + f.gzipBytes, 0), shellEagerJsGzipBytes: files.filter(f => shell.has(f.path) && /\.js$/.test(f.path)).reduce((n, f) => n + f.gzipBytes, 0), editorEagerJsGzipBytes: files.filter(f => editor.has(f.path) && /\.js$/.test(f.path)).reduce((n, f) => n + f.gzipBytes, 0), files };
}
const baseline = await measure('test-results/m02-baseline'), distribution = await measure('test-results/m02-distribution');
for (const mode of ['baseline', 'distribution']) execFileSync('tar', ['-czf', `test-results/m02-${mode}.tar.gz`, '-C', `test-results/m02-${mode}`, '.']);
const wasm = await Promise.all(['node_modules/@astral-sh/ruff-wasm-web/ruff_wasm_bg.wasm', 'node_modules/@wasm-fmt/gofmt/gofmt.wasm'].map(async file => { const bytes = await readFile(file); return { file, bytes: bytes.length, gzipBytes: gzipSync(bytes, { level: 9 }).length, sha256: hash(bytes) }; }));
const sourceFiles = ['package.json', 'package-lock.json', ...await walk('src/editor'), ...await walk('src/formatters'), ...await walk('tests/editor'), ...await walk('tests/formatters')];
const sources = await Promise.all(sourceFiles.map(async file => ({ file, sha256: hash(await readFile(file)) })));
const report = { measuredAt: new Date().toISOString(), environment: { node: process.version, os: os.release(), platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model, memoryBytes: os.totalmem() }, sourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), lockSha256: hash(lockBytes), sources, wasm, baseline, distribution,
  delta: { bytes: distribution.bytes - baseline.bytes, gzipBytes: distribution.gzipBytes - baseline.gzipBytes, frontendTarGzipBytes: (await stat('test-results/m02-distribution.tar.gz')).size - (await stat('test-results/m02-baseline.tar.gz')).size },
  frontendTarGzip: { baselineBytes: (await stat('test-results/m02-baseline.tar.gz')).size, distributionBytes: (await stat('test-results/m02-distribution.tar.gz')).size },
  shellBudget: { limitBytes: 200 * 1024, observedBytes: distribution.shellEagerJsGzipBytes, pass: distribution.shellEagerJsGzipBytes <= 200 * 1024 },
  installer: { measured: false, limitBytes: 25 * 1024 * 1024, pass: null, reason: 'This is the complete frontend asset distribution, including existing PDF/diagram assets and scoped notices; not a Tauri .app/DMG or native integration. No installer pass is inferred.' } };
await writeFile('test-results/m02-frontend-budget.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ wasm, baseline: { ...baseline, files: undefined }, distribution: { ...distribution, files: undefined }, delta: report.delta, frontendTarGzip: report.frontendTarGzip, shellBudget: report.shellBudget, installer: report.installer }, null, 2));
