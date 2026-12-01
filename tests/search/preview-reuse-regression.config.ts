import { defineConfig } from '@playwright/test';
import previous from '../preview/playwright.config';
export default defineConfig({ ...previous, testDir: '../preview', outputDir: '/tmp/fast-file-rv02-preview-001-regression-browser',
  use: { ...previous.use, baseURL: 'http://127.0.0.1:1463' }, webServer: { command: 'npx vite preview --config tests/preview/vite.config.ts --outDir /tmp/fast-file-rv02-preview-001-acorn-built --host 127.0.0.1 --port 1463 --strictPort --bypass-lock', url: 'http://127.0.0.1:1463/tests/preview/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
