import { defineConfig, devices } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: '**/search.spec.ts', workers: 1, fullyParallel: false, timeout: 60_000, expect: { timeout: 12_000 }, reporter: 'list', outputDir: '/tmp/quickfile-m02-search-browser',
  use: { baseURL: 'http://127.0.0.1:1473', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }, { name: 'webkit', use: devices['Desktop Safari'] }],
  webServer: { command: 'npx vite --config tests/search/vite.config.ts --host 127.0.0.1 --port 1473 --strictPort --bypass-lock', url: 'http://127.0.0.1:1473/tests/search/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
