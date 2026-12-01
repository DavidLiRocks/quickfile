import { defineConfig, devices } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: '*.spec.ts', workers: 1, fullyParallel: false, timeout: 45000,
  outputDir: '/tmp/fast-file-local-html-tests', reporter: 'list', use: { baseURL: 'http://127.0.0.1:1496', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }, { name: 'webkit', use: devices['Desktop Safari'] }],
  webServer: { command: 'npx vite --config tests/local-html/vite.config.ts --host 127.0.0.1 --port 1496 --strictPort', url: 'http://127.0.0.1:1496/tests/local-html/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
