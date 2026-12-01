import { defineConfig } from 'vite';
export default defineConfig({ server: { watch: null, hmr: false }, worker: { format: 'es' },
  build: { target: 'safari16', outDir: '/tmp/fast-file-product-editing-build', rollupOptions: { input: 'tests/product-editing/fixture.html' } } });
