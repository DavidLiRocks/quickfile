import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
const root = fileURLToPath(new URL('../../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'quickfile-m03-2-client-'));
const evidence = join(root, 'docs/0.3/implementation/m03-2-attachments', new Date().toISOString().replaceAll(':', '-'));
await mkdir(evidence, { recursive: true });
async function run(binary, args, log) {
  const child = spawn(join(root, 'node_modules/.bin', binary), args, { cwd: root, env: { ...process.env, TMPDIR: temp } });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output += bytes.toString(); process.stdout.write(bytes); });
  const code = await new Promise(resolve => child.on('close', resolve));
  await writeFile(join(evidence, log), output || `exit=${code}\n`);
  if (code !== 0) throw new Error(`${binary} failed: ${code}`);
}
console.log(JSON.stringify({ temp, evidence }));
try {
  await run('vitest', ['run', '--config', 'tests/m03-2/vitest.config.ts'], 'client-test.txt');
  await run('tsc', ['--project', 'tests/m03-2/tsconfig.json', '--noEmit'], 'client-typecheck.txt');
  await run('eslint', ['src/native/active-document-client.ts', 'tests/m03-2'], 'client-lint.txt');
  const sources = ['src/native/active-document-client.ts', 'src/contracts/v03.ts', 'src/contracts/canonical-json.ts', 'tests/m03-2/client.test.ts'];
  const hashes = Object.fromEntries(await Promise.all(sources.map(async path => [path, createHash('sha256').update(await readFile(join(root, path))).digest('hex')])));
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ layer: 'typed-boundary-bridge-double', status: 'passed', evidence, temp, sources: hashes, limits: ['No commands are registered in the product; no UI/buffer/save/PDF integration or product performance validation'] }, null, 2));
} catch (error) { await writeFile(join(evidence, 'failure.txt'), String(error)); process.exitCode = 1; }
