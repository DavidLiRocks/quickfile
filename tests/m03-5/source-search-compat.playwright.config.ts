import { defineConfig, devices } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: 'source-search-edit-compat.spec.ts', workers: 1, timeout: 15_000,
  outputDir: process.env.QF_SEARCH_COMPAT_OUT + '/artifacts',
  reporter: [['list'], ['json', { outputFile: process.env.QF_SEARCH_COMPAT_OUT + '/browser.json' }]],
  use: { baseURL: 'http://127.0.0.1:1479', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } }],
  webServer: { command: 'node tests/m03-5/serve-source-search-compat.mjs', url: 'http://127.0.0.1:1479/tests/workspace/fixture.html', reuseExistingServer: false, cwd: '../..' } });
