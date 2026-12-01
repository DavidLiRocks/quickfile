import { spawn } from 'node:child_process';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const out = path.join(repo, 'tests/acceptance/results'); await mkdir(out, { recursive: true });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function snapshot() {
  const result = {};
  async function walk(dir) {
    for (const item of await readdir(path.join(repo, dir), { withFileTypes: true })) {
      const name = `${dir}/${item.name}`;
      if (item.isDirectory()) { if (!['results', 'generated', 'evidence'].includes(item.name)) await walk(name); }
      else if (/\.(ts|mjs|json|html|css)$/.test(name)) result[name] = hash(await readFile(path.join(repo, name)));
    }
  }
  await walk('src'); await walk('tests');
  for (const name of ['package-lock.json', 'src-tauri/Cargo.lock', 'docs/specs/0.1/acceptance.md']) result[name] = hash(await readFile(path.join(repo, name)));
  return result;
}
const before = await snapshot(), startedAt = new Date().toISOString();
async function run(args) {
  const child = spawn(process.execPath, args, { cwd: repo, stdio: 'inherit' });
  return new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', code => resolve(code ?? 1)); });
}
const harnessExit = await run(['--test', 'tests/acceptance/harness.test.mjs']);
const unitExit = await run(['node_modules/vitest/vitest.mjs', 'run', '--config', 'tests/acceptance/vitest.config.ts', '--reporter=json', `--outputFile=${path.join(out, 'unit.json')}`]);
const unit = JSON.parse(await readFile(path.join(out, 'unit.json'), 'utf8'));
const after = await snapshot();
const changedDuringRun = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(name => before[name] !== after[name]);
const report = { startedAt, finishedAt: new Date().toISOString(), timezone: 'Asia/Shanghai', node: process.version,
  platform: process.platform, arch: process.arch, harnessExit, unitExit,
  tests: { total: unit.numTotalTests, passed: unit.numPassedTests, failed: unit.numFailedTests, pending: unit.numPendingTests },
  changedDuringRun, lockSha256: before['package-lock.json'], inputs: before,
  layer: 'logic + acceptance harness only', finalProductAcVerdict: 'all-pending-product-validation' };
await writeFile(path.join(out, 'baseline.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, inputs: `${Object.keys(before).length} hashes in ${path.join(out, 'baseline.json')}` }, null, 2));
process.exitCode = harnessExit || unitExit || (changedDuringRun.length ? 2 : 0);
