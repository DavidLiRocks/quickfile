import { defineConfig } from '@playwright/test';
import legacy from '../markdown/playwright.config';
// A built fixture isolates regression checks from other threads' Vite HMR writes.
export default defineConfig({ ...legacy, testDir: '../markdown', outputDir: '/tmp/quickfile-m02-preview-markdown-built', webServer: {
  command: 'npx vite preview --config tests/preview/legacy-markdown.vite.config.ts --host 127.0.0.1 --port 1432 --strictPort', url: 'http://127.0.0.1:1432/tests/markdown/fixture.html', reuseExistingServer: false, cwd: '../..',
} });
