import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { descriptor, sha256 } from './evidence.mjs';
const out = path.resolve('docs/0.3/implementation/m03-5-attachments', `${new Date().toISOString().replaceAll(/[:.]/g, '-')}-tool-checks`);
await mkdir(out, { recursive: true });
const files = [...execFileSync('rg', ['--files', 'tests/m03-5', 'src/contracts']).toString().trim().split('\n'), 'src/native/bulk-open-client.ts', 'src/native/client.ts', 'src/app/bulk-open-coordinator.ts', 'src/app/document-store.ts', 'src/session/coordinator.ts', 'src/session/schema.ts', 'src/session/snapshot.ts', 'src/domain/document.ts', 'src/domain/file-types.ts', 'src/domain/errors.ts', 'tests/m03-0/fixtures/contracts.json'];
const snapshot = () => Promise.all([...new Set(files)].sort().map(file => descriptor(path.resolve(file), 'tool-check-input', process.cwd())));
const before = await snapshot();
await writeFile(path.join(out, 'inputs-before.json'), JSON.stringify(before, null, 2) + '\n', { flag: 'wx' });
const commands = [
  [process.execPath, ['--test', 'tests/m03-5/evidence.test.mjs', 'tests/m03-5/timing.test.mjs', 'tests/m03-5/resources.test.mjs', 'tests/m03-5/workload.test.mjs']],
  [process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'tests/m03-5/vitest.config.ts']],
  [process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '--project', 'tests/m03-5/tsconfig.json']],
  [process.execPath, ['node_modules/eslint/bin/eslint.js', 'src/native/bulk-open-client.ts', 'src/app/bulk-open-coordinator.ts', 'tests/m03-5']],
  [process.execPath, ['tests/m03-5/native-smoke.mjs']],
  [process.execPath, ['tests/m03-5/selftest-series.mjs']],
  [process.execPath, ['tests/m03-5/replay-review-counterexamples.mjs']],
];
const results = [];
for (const [executable, args] of commands) {
  const startedAt = new Date().toISOString(), name = `check-${results.length + 1}`;
  const result = await new Promise(resolve => {
    const child = spawn(executable, args, { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    child.on('error', error => { stderr += error.message; });
    child.on('close', (code, signal) => resolve({ command: [executable, ...args], cwd: process.cwd(), startedAt, finishedAt: new Date().toISOString(), code, signal, stdout, stderr }));
  });
  for (const stream of ['stdout', 'stderr']) await writeFile(path.join(out, `${name}.${stream}.txt`), result[stream], { flag: 'wx' });
  const metadata = Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'stdout' && key !== 'stderr'));
  results.push({ ...metadata, stdout: `${name}.stdout.txt`, stderr: `${name}.stderr.txt` });
  console.log(JSON.stringify({ command: result.command, code: result.code, out }));
}
const after = await snapshot(), stable = JSON.stringify(before) === JSON.stringify(after);
await writeFile(path.join(out, 'inputs-after.json'), JSON.stringify(after, null, 2) + '\n', { flag: 'wx' });
const evidence = [];
for (const name of ['inputs-before.json', 'inputs-after.json', ...results.flatMap(row => [row.stdout, row.stderr])]) {
  const bytes = await readFile(path.join(out, name)); evidence.push({ path: name, bytes: bytes.length, sha256: sha256(bytes) });
}
await writeFile(path.join(out, 'results.json'), JSON.stringify({ status: stable && results.every(row => row.code === 0) ? 'passed-tool-checks-only' : 'failed', inputFingerprint: sha256(JSON.stringify(before)), inputsStable: stable, results, evidence, productPerformanceVerdict: 'unverified' }, null, 2) + '\n', { flag: 'wx' });
if (!stable || results.some(row => row.code !== 0)) process.exitCode = 1;
