import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: '**/reader.spec.ts', fullyParallel: false, workers: 1,
  timeout: 45_000, expect: { timeout: 15_000 }, reporter: 'list',
  outputDir: '/tmp/quickfile-m4-playwright',
  use: { baseURL: 'http://127.0.0.1:1434', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [ { name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } } ],
  webServer: { command: process.env.PDF_TEST_PREVIEW === '1'
    ? 'npx vite preview --config tests/pdf/build.config.ts --host 127.0.0.1 --port 1434 --strictPort'
    : 'npx vite --host 127.0.0.1 --port 1434 --strictPort --bypass-lock',
    url: 'http://127.0.0.1:1434/tests/pdf/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
