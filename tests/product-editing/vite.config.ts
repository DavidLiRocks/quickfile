import { defineConfig } from 'vite';
export default defineConfig({ server: { watch: null, hmr: false }, worker: { format: 'es' } });
