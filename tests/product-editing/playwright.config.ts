import { defineConfig, devices } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: '**/*.spec.ts', workers: 1, timeout: 45000,
  reporter: [['list'], ['json', { outputFile: '/tmp/quickfile-product-editing-results.json' }]],
  outputDir: '/tmp/quickfile-product-editing', use: { baseURL: 'http://127.0.0.1:1484', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } }],
  webServer: { command: process.env.PRODUCT_EDITING_BUILT === '1'
    ? 'npx vite preview --config tests/product-editing/vite.config.ts --host 127.0.0.1 --port 1484 --strictPort'
    : 'npx vite --config tests/product-editing/vite.config.ts --host 127.0.0.1 --port 1484 --strictPort --bypass-lock',
    url: 'http://127.0.0.1:1484/tests/product-editing/fixture.html', cwd: '../..', reuseExistingServer: false } });
