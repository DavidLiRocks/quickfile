import { defineConfig } from 'vite';
import { htmlRunnerPlugin } from './runner-plugin';
export default defineConfig({ plugins: [htmlRunnerPlugin()], build: { target: 'safari16', outDir: '/tmp/quickfile-m5-dist', emptyOutDir: true, rollupOptions: { input: 'tests/html/fixture.html' } }, worker: { format: 'es' } });
