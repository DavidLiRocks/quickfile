import { defineConfig } from 'vite';
export default defineConfig({ worker: { format: 'es' }, build: { target: 'safari16', outDir: '/tmp/fast-file-rv02-preview-worker', rollupOptions: { input: 'tests/search/preview-worker-fixture.html' } } });
