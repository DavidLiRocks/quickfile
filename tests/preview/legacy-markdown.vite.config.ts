import { defineConfig } from 'vite';
export default defineConfig({ worker: { format: 'es' }, build: { target: 'safari16', outDir: 'test-results/m02-preview-markdown-build', rollupOptions: { input: {
  markdown: 'tests/markdown/fixture.html', host: 'tests/markdown/host-fixture.html', navigation: 'tests/markdown/navigation-host-fixture.html', capacity: 'tests/markdown/capacity-fixture.html',
} } } });
