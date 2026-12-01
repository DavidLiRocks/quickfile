import { defineConfig, devices } from '@playwright/test';
// Existing product-adapter fixtures, not the Tauri shell. Never label WebKit as WKWebView.
export default defineConfig({
  testDir: '..', testMatch: ['markdown/layout.spec.ts', 'pdf/reader.spec.ts', 'html/reader.spec.ts'],
  fullyParallel: false, workers: 1, timeout: 45000, expect: { timeout: 15000 },
  outputDir: 'results/browser-artifacts',
  reporter: [['list'], ['json', { outputFile: 'results/browser.json' }]],
  use: { baseURL: 'http://127.0.0.1:1457', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [
    { name: 'markdown-chromium', testMatch: 'markdown/layout.spec.ts', use: { ...devices['Desktop Chrome'] } },
    { name: 'markdown-webkit', testMatch: 'markdown/layout.spec.ts', use: { ...devices['Desktop Safari'] } },
    // Existing PDF request-origin assertions require exactly 1434. Fail if busy, never reuse/kill its owner.
    { name: 'pdf-chromium', testMatch: 'pdf/reader.spec.ts', use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:1434' } },
    { name: 'pdf-webkit', testMatch: 'pdf/reader.spec.ts', use: { ...devices['Desktop Safari'], baseURL: 'http://127.0.0.1:1434' } },
    { name: 'html-chromium', testMatch: 'html/reader.spec.ts', use: { ...devices['Desktop Chrome'] } },
    { name: 'html-webkit', testMatch: 'html/reader.spec.ts', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: [
    { command: 'node node_modules/vite/bin/vite.js --config tests/acceptance/vite.components.config.ts',
      url: 'http://127.0.0.1:1457/tests/markdown/fixture.html', reuseExistingServer: false, cwd: '../..' },
    { command: 'node node_modules/vite/bin/vite.js --config tests/acceptance/vite.components.config.ts --mode acceptance-pdf',
      url: 'http://127.0.0.1:1434/tests/pdf/fixture.html', reuseExistingServer: false, cwd: '../..' },
  ],
});
