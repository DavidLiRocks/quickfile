import { defineConfig } from 'vite';
import path from 'node:path';
import { minifyShell } from '../../scripts/minify-shell';
const root = path.resolve(import.meta.dirname, '../..');
const entry = path.join(root, 'tests/m03-5/diagnostics-web/entry.ts');
// The diagnostic entry awaits fixture setup. Keep those two entry modules
// outside the shared shell so a grammar import cannot await its own entry TLA.
const fixture = path.join(root, 'tests/m03-5/deferred-editor-web/entry.ts');
export default defineConfig({ root, publicDir: false, plugins: [minifyShell()], worker: { format: 'es' },
  build: { target: 'safari16', manifest: true, minify: 'oxc', modulePreload: { polyfill: false },
    rollupOptions: { input: 'tests/m03-5/diagnostics-web/index.html', output: {
      minify: { compress: { target: 'safari16', treeshake: { propertyReadSideEffects: 'always' } }, mangle: true },
      manualChunks(id, meta) {
        if (id === entry || id === fixture) return;
        function startup(value: string, seen = new Set<string>()): boolean {
          if (value === entry) return true; if (seen.has(value)) return false; seen.add(value);
          return (meta.getModuleInfo(value)?.importers ?? []).some(parent => startup(parent, new Set(seen)));
        }
        return startup(id) ? 'shell' : undefined;
      },
    } } } });
