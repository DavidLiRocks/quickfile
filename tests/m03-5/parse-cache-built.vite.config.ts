import { defineConfig } from 'vite';
export default defineConfig({ root: new URL('../..', import.meta.url).pathname, publicDir: false, worker: { format: 'es' },
  define: { __QUICKFILE_ACCEPTANCE__: 'false' }, build: { target: 'safari16', manifest: true, modulePreload: { polyfill: false }, rollupOptions: { input: ['tests/m03-5/parse-cache-web/index.html', 'tests/m03-5/parse-cache-lazy-web/index.html'] } } });
