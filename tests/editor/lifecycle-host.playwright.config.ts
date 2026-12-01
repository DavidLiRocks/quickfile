import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: 'lifecycle-host.spec.ts', workers: 1, timeout: 30_000,
  outputDir: '../../test-results/m02-2a-host', reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:1454', viewport: { width: 1000, height: 700 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } }],
  webServer: { command: 'node_modules/.bin/vite --host 127.0.0.1 --port 1454 --strictPort --bypass-lock', url: 'http://127.0.0.1:1454/tests/editor/lifecycle-host.html', reuseExistingServer: false, cwd: '../..' },
});
