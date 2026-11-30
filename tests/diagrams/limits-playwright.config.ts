import { defineConfig } from '@playwright/test';
import base from './playwright.config';
export default defineConfig({
  ...base, testMatch: '**/limits.spec.ts',
  reporter: [['list'], ['json', { outputFile: '/tmp/fast-file-ac46-headless.json' }]],
  outputDir: '/tmp/fast-file-ac46-headless', use: { ...base.use, baseURL: 'http://127.0.0.1:1435' },
  webServer: { command: 'npx vite --config tests/diagrams/limits-vite.config.ts --host 127.0.0.1 --port 1435 --strictPort',
    url: 'http://127.0.0.1:1435/tests/diagrams/limits-fixture.html', reuseExistingServer: false, cwd: '../..' },
});
