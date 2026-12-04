import { defineConfig, devices } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: 'originals.spec.ts', workers: 1, fullyParallel: false, timeout: 180_000,
  expect: { timeout: 20_000 }, outputDir: process.env.QF_PREVIEW_TEST_OUTPUT,
  reporter: [['list'], ['json', { outputFile: process.env.QF_PREVIEW_TEST_REPORT }]],
  use: { baseURL: process.env.QF_PREVIEW_ORIGIN, viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1180, height: 800 } } }, { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1180, height: 800 } } }],
});
