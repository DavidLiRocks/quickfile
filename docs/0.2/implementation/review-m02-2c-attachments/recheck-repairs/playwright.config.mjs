import { defineConfig, devices } from '@playwright/test';
export default defineConfig({ testDir: import.meta.dirname, testMatch: ['original.spec.ts', 'author-regressions.spec.ts', 'boundaries.spec.ts'], workers: 1, timeout: 15000,
  reporter: [['list'], ['json', { outputFile: new URL('./browser-results.json', import.meta.url).pathname }]],
  outputDir: new URL('./browser-artifacts', import.meta.url).pathname,
  use: { baseURL: 'http://127.0.0.1:1478', viewport: { width: 1180, height: 800 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'webkit', use: { ...devices['Desktop Safari'] } }],
});
