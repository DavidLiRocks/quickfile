import { defineConfig } from 'vitest/config';
import { rm } from 'node:fs/promises';

const includePreflight = process.env.FAST_FILE_PREFLIGHT === '1';

export default defineConfig({
  clearScreen: false,
  define: { __FAST_FILE_ACCEPTANCE__: JSON.stringify(process.env.FAST_FILE_ACCEPTANCE_BUILD === '1') },
  server: { port: 1420, strictPort: true },
  build: { target: 'safari16', manifest: true, rollupOptions: { input: includePreflight
    ? { main:'index.html', preflight: 'scripts/preflight.html' }
    : { main:'index.html' } } },
  plugins: [{ name: 'exclude-preflight-fixtures-from-release', async closeBundle() {
    if (!includePreflight) await rm('dist/samples', { recursive: true, force: true });
  } }],
  worker: { format: 'es' },
  test: { include: ['tests/**/*.test.ts'] },
});
