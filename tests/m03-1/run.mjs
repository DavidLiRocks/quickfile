import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const output = resolve(root, 'docs/0.3/implementation/m03-1-attachments', runId);
await mkdir(output, { recursive: true });
const choices = new Set(process.argv.slice(2).map(arg => arg.replace(/^--/, '')));
const checks = [
  ['typecheck', 'npx', ['tsc', '--noEmit']],
  ['unit', 'npx', ['vitest', 'run', '--config', 'tests/m03-1/vitest-all.config.ts']],
  ['lint', 'npx', ['eslint', 'src', 'tests', 'vite.config.ts', 'playwright.config.ts']],
  ['build', 'npx', ['vite', 'build', '--config', 'tests/m03-1/vite.config.ts']],
  ['browser', 'npx', ['playwright', 'test', '--config', 'tests/m03-1/playwright.config.ts']],
  ['rust', process.env.CARGO ?? resolve(homedir(), '.cargo/bin/cargo'), ['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--', '--nocapture']],
];
const inputs = ['tests/m03-1/vitest-all.config.ts', 'tests/m03-1/browser.spec.ts', 'tests/m03-1/model.test.ts', 'tests/m03-1/fixture.ts', 'tests/m03-1/playwright.config.ts', 'tests/m03-1/vite.config.ts', 'tests/m03-1/run.mjs', 'src/ui/layout.ts', 'src/ui/filename-label.ts', 'src/domain/outline.ts', 'src/session/snapshot.ts', 'src/app/reading-fullscreen.ts', 'src/domain/document.ts', 'src/domain/file-types.ts', 'tests/ui/controller-intent.test.ts', 'tests/product-editing/experience.spec.ts', 'tests/product-editing/reading-start.spec.ts', 'tests/product-editing/reading-entrypaths.spec.ts', 'src/app/document-store.ts', 'src/app/controller.ts', 'src/app/editing-runtime.ts', 'src/session/coordinator.ts', 'src/session/schema.ts', 'src/ui/shell.ts', 'src/ui/sidebar-drag.ts', 'src/ui/sidebar-list-model.ts', 'src/ui/outline-controller.ts', 'src/ui/outline-tree-view.ts', 'src/ui/reading-preferences.ts', 'src/ui/reading-splitter.ts', 'src/ui/reading-workspace.ts', 'src/ui/reading-workspace.css', 'src/style.css', 'src-tauri/src/session.rs'];
const hashes = async () => Object.fromEntries(await Promise.all(inputs.map(async path => [path, createHash('sha256').update(await readFile(resolve(root, path))).digest('hex')])));
const report = { runId, diagnosticOnly: true, scope: 'M1 implementation checks; no installed performance/IME/Finder acceptance', before: await hashes(), checks: [] };
for (const [name, command, args] of checks) {
  if (choices.size && !choices.has(name)) continue;
  const started = new Date().toISOString(); let stdout = '', stderr = '';
  const code = await new Promise((resolveExit, reject) => {
    const child = spawn(command, args, { cwd: root, env: { ...process.env, CARGO_TARGET_DIR: '/tmp/quickfile-m03-1-target', M03_1_RUN_DIR: output }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject); child.on('exit', resolveExit);
  });
  await writeFile(resolve(output, `${name}.txt`), stdout + stderr);
  report.checks.push({ name, command, args, started, finished: new Date().toISOString(), exitCode: code });
  console.log(`${name}: ${code === 0 ? 'passed' : 'FAILED'} (${resolve(output, `${name}.txt`)})`);
}
report.after = await hashes(); report.changedDuringChecks = inputs.filter(path => report.before[path] !== report.after[path]);
await writeFile(resolve(output, 'index.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`Evidence: ${output}`); process.exitCode = report.checks.every(check => check.exitCode === 0) && !report.changedDuringChecks.length ? 0 : 1;
