import { defineConfig, devices } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: '**/preview.spec.ts', workers: 1, fullyParallel: false, timeout: 90_000, reporter: 'list', outputDir: '/tmp/quickfile-m02-preview-browser',
  use: { baseURL: 'http://127.0.0.1:1463', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }, { name: 'webkit', use: devices['Desktop Safari'] }],
  webServer: { command: process.env.QUICKFILE_PREVIEW_BUILT === '1' ? 'npx vite preview --config tests/preview/vite.config.ts --host 127.0.0.1 --port 1463 --strictPort' : 'npx vite --config tests/preview/vite.config.ts --host 127.0.0.1 --port 1463 --strictPort --bypass-lock', url: 'http://127.0.0.1:1463/tests/preview/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
