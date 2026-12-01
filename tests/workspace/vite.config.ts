import { defineConfig } from 'vite';
export default defineConfig({
  root: new URL('../..', import.meta.url).pathname,
  cacheDir: new URL('../../node_modules/.cache/fast-file-workspace-vite', import.meta.url).pathname,
  publicDir: false,
  optimizeDeps: { include: ['parse5'] },
  worker: { format: 'es' },
  server: { host: '127.0.0.1', port: 1463, strictPort: true },
});
