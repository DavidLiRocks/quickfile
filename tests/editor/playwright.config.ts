import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: '**/frontend.spec.ts', workers: 1, fullyParallel: false, timeout: 90_000,
  outputDir: '../../test-results/m02-frontend-browser', reporter: [['list'], ['json', { outputFile: 'test-results/m02-frontend-browser.json' }]],
  use: { baseURL: 'http://127.0.0.1:1452', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } }],
  webServer: { command: process.env.QUICKFILE_FRONTEND_BUILT === '1' ? 'npx vite preview --config tests/editor/vite.config.ts --host 127.0.0.1 --port 1452 --strictPort' : 'npx vite --config tests/editor/vite.config.ts', url: 'http://127.0.0.1:1452/tests/editor/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
