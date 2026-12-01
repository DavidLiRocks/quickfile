import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
export default defineConfig({
  testDir: `${root}tests/editor`, testMatch: 'lifecycle-host.spec.ts', workers: 1, timeout: 30_000,
  outputDir: `${root}test-results/review-m02-2a`, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:1476', viewport: { width: 1000, height: 700 } },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } }],
  webServer: { command: 'node_modules/.bin/vite --host 127.0.0.1 --port 1476 --strictPort --bypass-lock',
    url: 'http://127.0.0.1:1476/tests/editor/lifecycle-host.html', reuseExistingServer: false, cwd: root },
});
