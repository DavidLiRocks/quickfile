import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
export default defineConfig({ testDir: '..', testMatch: ['m03-1/browser.spec.ts', 'product-editing/*.spec.ts'], workers: 1, timeout: 45000,
  reporter: [['list'], ['json', { outputFile: process.env.M03_1_RUN_DIR ? `${process.env.M03_1_RUN_DIR}/browser-results.json` : fileURLToPath(new URL('../../docs/0.3/implementation/m03-1-attachments/browser-results.json', import.meta.url)) }]],
  outputDir: process.env.M03_1_RUN_DIR ? `${process.env.M03_1_RUN_DIR}/browser-artifacts` : '/tmp/quickfile-m03-1-browser', use: { baseURL: 'http://127.0.0.1:1489', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1180, height: 800 } } }, { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1180, height: 800 } } }],
  webServer: { command: 'npx vite --config tests/m03-1/vite.config.ts --host 127.0.0.1 --port 1489 --strictPort --bypass-lock',
    url: 'http://127.0.0.1:1489/tests/m03-1/fixture.html', cwd: '../..', reuseExistingServer: false } });
