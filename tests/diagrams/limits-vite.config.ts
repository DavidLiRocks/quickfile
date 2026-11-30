import { defineConfig } from 'vite';
export default defineConfig({
  root: new URL('../..', import.meta.url).pathname,
  define: { __FAST_FILE_ACCEPTANCE__: true },
  server: { hmr: false, watch: null }, worker: { format: 'es' },
});
