import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '../../../../..');
const output = process.env.M1_RECHECK_OUTPUT;
if (!output) throw new Error('M1_RECHECK_OUTPUT required');
export default defineConfig({ testDir: root,
  testMatch: ['docs/0.2/implementation/review-m02-1-attachments/recheck-9a3b3abe/browser.spec.ts', 'tests/integration-shell/review-regressions.spec.ts'],
  workers: 1, timeout: 30000, outputDir: path.join(output, 'browser-artifacts'),
  reporter: [['list'], ['json', { outputFile: path.join(output, 'browser-results.json') }]],
  use: { baseURL: 'http://127.0.0.1:1477', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], permissions: ['local-network-access'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } }],
});
