import { defineConfig } from 'vite';
import { rm } from 'node:fs/promises';
export default defineConfig(({ mode }) => ({
  root: new URL('../..', import.meta.url).pathname,
  publicDir: mode === 'baseline' || mode === 'distribution' ? 'public' : false,
  define: { __FAST_FILE_ACCEPTANCE__: 'false' },
  worker: { format: 'es' },
  server: { host: '127.0.0.1', port: 1452, strictPort: true },
  build: { target: 'safari16', manifest: true, outDir: `test-results/m02-${mode}`, rollupOptions: { input: (mode === 'baseline' ? { main: 'index.html' } : mode === 'distribution' ? { main: 'index.html', frontend: 'tests/editor/fixture.html' } : { frontend: 'tests/editor/fixture.html' }) as Record<string, string> } },
  plugins: [{ name: 'omit-old-samples', async closeBundle() { await rm(`test-results/m02-${mode}/samples`, { recursive: true, force: true }); } }],
}));
