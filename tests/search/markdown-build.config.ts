import { defineConfig } from 'vite';
export default defineConfig({ worker: { format: 'es' }, build: { target: 'safari16', outDir: '/tmp/quickfile-m02-markdown-m3b', rollupOptions: { input: ['tests/markdown/fixture.html', 'tests/markdown/host-fixture.html', 'tests/markdown/capacity-fixture.html', 'tests/markdown/navigation-host-fixture.html'] } } });
