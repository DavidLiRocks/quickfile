import { defineConfig } from '@playwright/test';
import base from './playwright.config';
export default defineConfig({
  ...base, testMatch: '**/navigation-repro.spec.ts',
  reporter: [['list'], ['json', { outputFile: '/tmp/quickfile-m3-navigation-repro.json' }]],
  outputDir: '/tmp/quickfile-m3-navigation-repro',
  use: { ...base.use, baseURL: 'http://127.0.0.1:1434' },
  webServer: { command: 'npx vite --config tests/diagrams/vite.config.ts --host 127.0.0.1 --port 1434 --strictPort',
    url: 'http://127.0.0.1:1434/tests/diagrams/navigation-fixture.html', reuseExistingServer: false, cwd: '../..' },
});
