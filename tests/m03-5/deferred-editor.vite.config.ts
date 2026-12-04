import { defineConfig } from 'vite';
import { htmlRunnerPlugin } from '../html/runner-plugin';
export default defineConfig({ root: new URL('../..', import.meta.url).pathname, publicDir: false,
  cacheDir: '/private/tmp/quickfile-m03-5-deferred-editor-cache', plugins: [htmlRunnerPlugin()], worker: { format: 'es' },
  optimizeDeps: { entries: ['tests/m03-5/deferred-editor-web/index.html', 'tests/product-editing/fixture.html'] },
  server: { host: '127.0.0.1', port: 1478, strictPort: true, watch: null, hmr: false } });
