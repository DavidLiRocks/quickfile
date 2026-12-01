import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: ['workspace.spec.ts', 'review-regressions.spec.ts'], workers: 1, timeout: 30_000,
  outputDir: './test-results/artifacts', reporter: [['list'], ['json', { outputFile: new URL('./test-results/browser.json', import.meta.url).pathname }]],
  use: { baseURL: 'http://127.0.0.1:1463', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } }],
  webServer: { command: 'node_modules/.bin/vite --config tests/workspace/vite.config.ts', url: 'http://127.0.0.1:1463/tests/workspace/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
