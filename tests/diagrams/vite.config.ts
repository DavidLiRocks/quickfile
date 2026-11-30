import { defineConfig } from 'vite';
export default defineConfig({
  root: new URL('../..', import.meta.url).pathname,
  clearScreen: false,
  // Shared-workspace changes must not reload an in-progress integration fixture.
  server: { hmr: false, watch: null },
  worker: { format: 'es' },
});
