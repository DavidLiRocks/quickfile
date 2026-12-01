import { defineConfig, devices } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: '**/preview-worker.spec.ts', workers: 1, fullyParallel: false, timeout: 60_000, reporter: 'list', preserveOutput: 'always', outputDir: '/tmp/fast-file-rv02-preview-worker-browser',
  use: { baseURL: 'http://127.0.0.1:1497', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }, { name: 'webkit', use: devices['Desktop Safari'] }],
  webServer: { command: 'npx vite preview --config tests/search/preview-worker-build.config.ts --host 127.0.0.1 --port 1497 --strictPort', url: 'http://127.0.0.1:1497/tests/search/preview-worker-fixture.html', reuseExistingServer: false, cwd: '../..' },
});
