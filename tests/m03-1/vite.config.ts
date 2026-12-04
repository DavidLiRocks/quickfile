import { defineConfig } from 'vite';
import { htmlRunnerPlugin } from '../html/runner-plugin';
export default defineConfig({ cacheDir: '/tmp/quickfile-m03-1-vite-cache', plugins: [htmlRunnerPlugin()],
  server: { watch: null, hmr: false }, worker: { format: 'es' },
  build: { target: 'safari16', outDir: '/tmp/quickfile-m03-1-build', emptyOutDir: true,
    rollupOptions: { input: ['tests/m03-1/fixture.html', 'tests/product-editing/fixture.html'] } } });
