import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: '**/product.spec.ts', fullyParallel: false, workers: 1,
  timeout: 60_000, expect: { timeout: 15_000 },
  reporter: [['list'], ['json', { outputFile: '/tmp/fast-file-m3-playwright-report.json' }]],
  outputDir: '/tmp/fast-file-m3-playwright',
  use: { baseURL: 'http://127.0.0.1:1433', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: { command: 'npx vite --config tests/diagrams/vite.config.ts --host 127.0.0.1 --port 1433 --strictPort', url: 'http://127.0.0.1:1433/tests/diagrams/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
