import { defineConfig } from '@playwright/test';
import previous from '../markdown/playwright.config';
export default defineConfig({ ...previous, testDir: '../markdown', outputDir: '/tmp/quickfile-m02-markdown-m3b-built-browser',
  use: { ...previous.use, baseURL: 'http://127.0.0.1:1474' }, webServer: { command: 'npx vite preview --config tests/search/markdown-build.config.ts --host 127.0.0.1 --port 1474 --strictPort', url: 'http://127.0.0.1:1474/tests/markdown/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
