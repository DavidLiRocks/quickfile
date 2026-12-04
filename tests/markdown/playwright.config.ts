import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: '**/layout.spec.ts', fullyParallel: false, workers: 1,
  timeout: 30_000, expect: { timeout: 10_000 }, reporter: 'list',
  outputDir: '/tmp/quickfile-m2-playwright',
  use: { baseURL: 'http://127.0.0.1:1432', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: { command: 'npx vite --host 127.0.0.1 --port 1432 --strictPort', url: 'http://127.0.0.1:1432/tests/markdown/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
