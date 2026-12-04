import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
const root = path.resolve(import.meta.dirname, '../..');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'quickfile-m03-2-main-checks-'));
const target = process.env.QF_M03_2_TARGET ?? path.join(temporary, 'target');
const evidence = path.join(root, 'docs/0.3/implementation/m03-2-attachments', new Date().toISOString().replaceAll(':', '-') + '-main-checks');
await mkdir(evidence, { recursive: true }); await mkdir(path.join(temporary, 'fs'));
const env = { ...process.env, PATH: `/Users/newmac/.cargo/bin:${process.env.PATH}`, RUSTUP_TOOLCHAIN: '1.100.1', CARGO_TARGET_DIR: target, QF_M03_2_FS_ROOT: path.join(temporary, 'fs') };
const result = { layer: 'actual-main-product-source-compile-tests-and-lint', temporary, target, evidence, checks: [] };
async function run(binary, args, log) {
  const child = spawn(binary, args, { cwd: root, env }); let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output += bytes.toString(); process.stdout.write(bytes); });
  const code = await new Promise(resolve => child.on('close', resolve));
  await writeFile(path.join(evidence, log), output || `exit=${code}\n`); result.checks.push({ binary, args, code, log });
  if (code !== 0) throw new Error(`${binary} failed: ${code}`);
}
console.log(JSON.stringify({ temporary, target, evidence }));
try {
  await run('/Users/newmac/.cargo/bin/cargo', ['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--', '--test-threads=1'], 'cargo-test.txt');
  await run('/Users/newmac/.cargo/bin/cargo', ['clippy', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--all-targets', '--', '-D', 'warnings'], 'cargo-clippy.txt');
  await run(path.join(root, 'node_modules/.bin/tsc'), ['--noEmit'], 'typecheck.txt');
  await run(path.join(root, 'node_modules/.bin/eslint'), ['src/app/controller.ts', 'src/app/editing-runtime.ts', 'src/app/text-session.ts', 'src/app/save-coordinator.ts', 'src/app/leave-coordinator.ts', 'src/app/external-update-coordinator.ts', 'src/app/probe-document-read.ts', 'src/app/settings-exit-choice.ts', 'src/app/product-reader.ts', 'src/app/renderer-host.ts', 'src/app/diagnostic-store.ts', 'src/app/text-preview-host.ts', 'src/app/product-renderers.ts', 'src/app/text-product-renderers.ts', 'src/app/command-router.ts', 'src/renderers/contracts.ts', 'src/native/active-document-client.ts', 'src/native/text-client.ts', 'src/native/client.ts', 'src/main.ts', 'src/editor/buffers.ts', 'tests/m03-2'], 'lint.txt');
  await run(path.join(root, 'node_modules/.bin/vitest'), ['run', 'tests/m03-2', 'tests/save', 'tests/domain/text-client.test.ts', 'tests/editor/buffers.test.ts', 'tests/ui/controller-intent.test.ts', 'tests/preview/host.test.ts'], 'vitest.txt');
  const sources = ['src-tauri/src/active_document.rs', 'src-tauri/src/active_watch.rs', 'src-tauri/src/immutable_snapshot.rs', 'src-tauri/src/probe_receipts.rs', 'src-tauri/src/save.rs', 'src-tauri/src/text_read.rs', 'src-tauri/src/registry.rs', 'src-tauri/src/broker.rs', 'src-tauri/src/main.rs', 'src-tauri/src/native02.rs', 'src-tauri/src/migration.rs', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'src/app/controller.ts', 'src/app/text-session.ts', 'src/app/external-update-coordinator.ts', 'src/main.ts'];
  result.sources = Object.fromEntries(await Promise.all(sources.map(async file => [file, createHash('sha256').update(await readFile(path.join(root, file))).digest('hex')])));
  result.status = 'passed';
} catch (cause) { result.status = 'failed'; result.error = String(cause); process.exitCode = 1; }
await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2));
