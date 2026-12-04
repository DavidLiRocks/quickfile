import { defineConfig, devices } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: 'deferred-editor.spec.ts', workers: 1, timeout: 30_000,
  outputDir: process.env.QF_DEFERRED_ARTIFACTS ?? '/private/tmp/quickfile-m03-5-deferred-editor-results',
  reporter: [['list'], ['json', { outputFile: process.env.QF_DEFERRED_REPORT ?? '/private/tmp/quickfile-m03-5-deferred-editor-results.json' }]],
  use: { baseURL: 'http://127.0.0.1:1478', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } }],
  webServer: { command: 'node_modules/.bin/vite --config tests/m03-5/deferred-editor.vite.config.ts',
    url: 'http://127.0.0.1:1478/tests/m03-5/deferred-editor-web/', reuseExistingServer: false, cwd: '../..' } });
