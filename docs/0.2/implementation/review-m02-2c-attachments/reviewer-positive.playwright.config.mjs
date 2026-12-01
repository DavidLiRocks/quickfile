import { defineConfig, devices } from '@playwright/test';
import fs from 'node:fs';
const { snapshotRoot } = JSON.parse(fs.readFileSync(new URL('./reviewer-snapshot-start.json', import.meta.url)));
export default defineConfig({ testDir: `${snapshotRoot}/tests/workspace`, testMatch: 'workspace.spec.ts', workers: 1, timeout: 45000,
  reporter: [['list'], ['json', { outputFile: new URL('./reviewer-positive-browser-results.json', import.meta.url).pathname }]],
  outputDir: new URL('./reviewer-positive-browser-artifacts', import.meta.url).pathname,
  use: { baseURL: 'http://127.0.0.1:1478', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } }],
});
