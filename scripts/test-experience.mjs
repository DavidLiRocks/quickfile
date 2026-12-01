import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'test-results/experience-02');
await mkdir(output, { recursive: true });
const env = { ...process.env };
delete env.FAST_FILE_ACCEPTANCE_BUILD;
delete env.FAST_FILE_PREFLIGHT;
const steps = [
  { name: 'prepare offline browser assets', command: process.execPath, args: ['scripts/prepare-assets.mjs'] },
  // A fixed preview build prevents Vite dependency optimization/HMR from
  // navigating away while a real worker or staged preview is activating.
  { name: 'build live preview fixture', command: path.join(root, 'node_modules/.bin/vite'), args: ['build', '--config', 'tests/preview/vite.config.ts'] },
  { name: 'build formatter lifecycle fixture', command: path.join(root, 'node_modules/.bin/vite'), args: ['build', '--config', 'tests/search/preview-worker-build.config.ts'] },
  ...[
    ['reading list and shell', 'tests/integration-shell/playwright.config.ts'],
    ['editor lifecycle', 'tests/editor/lifecycle-host.playwright.config.ts'],
    ['workspace tools and dialogs', 'tests/workspace/playwright.config.ts'],
    ['live text preview', 'tests/preview/playwright.config.ts'],
    ['formatter worker ownership and cancellation', 'tests/search/preview-worker.playwright.config.ts'],
    ['preview search and PDF commands', 'tests/search/playwright.config.ts'],
    ['product editing and desktop coordination', 'tests/product-editing/playwright.config.ts'],
  ].map(([name, config]) => ({ name, command: path.join(root, 'node_modules/.bin/playwright'), args: ['test', '--config', config],
    env: config === 'tests/preview/playwright.config.ts' ? { FAST_FILE_PREVIEW_BUILT: '1' } : {} })),
];
const results = [];
try {
  for (const step of steps) {
    const startedAt = new Date().toISOString();
    console.log(`\nRunning ${step.name}`);
    const exitCode = await new Promise((resolve, reject) => {
      const child = spawn(step.command, step.args, { cwd: root, env: { ...env, ...step.env }, stdio: 'inherit' });
      child.on('error', reject); child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    });
    results.push({ ...step, startedAt, finishedAt: new Date().toISOString(), exitCode });
    if (exitCode !== 0) { process.exitCode = exitCode; break; }
  }
} finally {
  await writeFile(path.join(output, 'result.json'), JSON.stringify({
    scope: '0.2 browser component/product modules with injected native transport; physical WK/installed acceptance remains separate',
    passed: results.length === steps.length && results.every(result => result.exitCode === 0), results,
  }, null, 2) + '\n');
}
