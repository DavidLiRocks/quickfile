import { defineConfig } from 'vite';
/** Standalone product-adapter bundling check; does not alter the application's inputs. */
export default defineConfig({
  build: { target: 'safari16', outDir: '/tmp/quickfile-m4-dist', emptyOutDir: true,
    rollupOptions: { input: 'tests/pdf/fixture.html' } },
  worker: { format: 'es' },
});
