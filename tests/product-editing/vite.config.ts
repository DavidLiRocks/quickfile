import { defineConfig } from 'vite';
import { htmlRunnerPlugin } from '../html/runner-plugin';
export default defineConfig({ plugins: [htmlRunnerPlugin()], server: { watch: null, hmr: false }, worker: { format: 'es' },
  build: { target: 'safari16', outDir: '/tmp/quickfile-product-editing-build', rollupOptions: { input: 'tests/product-editing/fixture.html' } } });
