import { defineConfig } from '@playwright/test';
import previous from '../markdown/playwright.config';
export default defineConfig({ ...previous, testDir: '../markdown', outputDir: '/tmp/quickfile-m02-markdown-m3b-browser',
  use: { ...previous.use, baseURL: 'http://127.0.0.1:1474' }, webServer: { command: 'npx vite --host 127.0.0.1 --port 1474 --strictPort --bypass-lock', url: 'http://127.0.0.1:1474/tests/markdown/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
