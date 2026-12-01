import { defineConfig } from '@playwright/test';
import previous from '../pdf/playwright.config';
export default defineConfig({ ...previous, testDir: '../pdf', outputDir: '/tmp/fast-file-m02-pdf-m3b-built-browser',
  use: { ...previous.use, baseURL: 'http://127.0.0.1:1434' }, webServer: { command: 'npx vite preview --config tests/pdf/build.config.ts --outDir /tmp/fast-file-m02-pdf-m3b --host 127.0.0.1 --port 1434 --strictPort', url: 'http://127.0.0.1:1434/tests/pdf/fixture.html', reuseExistingServer: false, cwd: '../..' },
});
