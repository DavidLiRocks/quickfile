import { defineConfig } from '@playwright/test';
import previous from '../preview/playwright.config';
export default defineConfig({ ...previous, testDir: '../preview', outputDir: '/tmp/quickfile-m02-preview-m3b-browser', use: { ...previous.use, baseURL: 'http://127.0.0.1:1463' },
  webServer: { command: 'npx vite preview --config tests/preview/vite.config.ts --outDir /tmp/quickfile-m02-preview-m3b --host 127.0.0.1 --port 1463 --strictPort', url: 'http://127.0.0.1:1463/tests/preview/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
