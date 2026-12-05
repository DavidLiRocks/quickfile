import { defineConfig } from 'vite';
import { htmlRunnerPlugin } from './runner-plugin';
export default defineConfig({
  cacheDir: 'node_modules/.cache/quickfile-html-vite',
  plugins: [htmlRunnerPlugin()], worker: { format: 'es' },
  optimizeDeps: { entries: ['tests/html/fixture.html'], include: ['parse5', 'css-tree'] },
});
