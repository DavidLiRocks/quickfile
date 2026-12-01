import { defineConfig } from '@playwright/test';
import previous from '../html/playwright.config';
export default defineConfig({ ...previous, testDir: '../html', outputDir: '/tmp/fast-file-m02-html-m3b-built-browser',
  use: { ...previous.use, baseURL: 'http://127.0.0.1:1476' }, webServer: { command: 'npx vite preview --config tests/html/build.config.ts --outDir /tmp/fast-file-m02-html-m3b --host 127.0.0.1 --port 1476 --strictPort', url: 'http://127.0.0.1:1476/tests/html/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
