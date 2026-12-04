import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: '**/reader.spec.ts', fullyParallel: false, workers: 1, timeout: 35_000, expect: { timeout: 10_000 }, reporter: 'list',
  outputDir: '/tmp/quickfile-m5-playwright',
  use: { baseURL: 'http://127.0.0.1:1435', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } }],
  webServer: { command: process.env.HTML_TEST_PREVIEW === '1'
    ? 'npx vite preview --config tests/html/build.config.ts --host 127.0.0.1 --port 1435 --strictPort'
    : 'npx vite --config tests/html/dev.config.ts --host 127.0.0.1 --port 1435 --strictPort --bypass-lock',
    url: 'http://127.0.0.1:1435/tests/html/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
