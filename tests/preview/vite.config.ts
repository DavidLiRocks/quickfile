import { defineConfig } from 'vite';
import { htmlRunnerPlugin } from '../html/runner-plugin';
export default defineConfig({ plugins: [htmlRunnerPlugin()], worker: { format: 'es' }, build: { target: 'safari16', outDir: 'test-results/m02-preview-build', rollupOptions: { input: 'tests/preview/fixture.html' } } });
