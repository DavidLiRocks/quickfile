import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './tests/integration', fullyParallel: false, workers: 1,
  outputDir:'test-results/playwright-artifacts',
  timeout: 90000, expect: { timeout: 10000 },
  reporter: [['list'], ['json', { outputFile: 'test-results/playwright.json' }]],
  use: { baseURL: 'http://127.0.0.1:1420', trace: 'retain-on-failure' },
  projects: [ { name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } } ],
  webServer: [
    { command: 'npm run preview -- --port 1420', url: 'http://127.0.0.1:1420/scripts/preflight.html', reuseExistingServer: false },
    { command: 'node scripts/canary-server.mjs', url: 'http://127.0.0.1:17391/count', reuseExistingServer: false },
  ],
});
