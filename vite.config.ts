import { defineConfig } from 'vitest/config';
import { readdir, readFile, rm } from 'node:fs/promises';
import tauriConfig from './src-tauri/tauri.conf.json' with { type: 'json' };
import {shellChunk} from './scripts/shell-chunk';
import {minifyShell} from './scripts/minify-shell';

const includePreflight = process.env.QUICKFILE_PREFLIGHT === '1';
// Tauri applies the production policy when it serves the bundle. In dev,
// Vite serves the app document and must enforce its own child-frame boundary.
const framePolicy = tauriConfig.app.security.csp.split(';').map(value => value.trim())
  .find(value => value.startsWith('frame-src '));
if (!framePolicy) throw new Error('QuickFile requires a frame-src policy.');

export default defineConfig({
  clearScreen: false,
  define: { __QUICKFILE_ACCEPTANCE__: JSON.stringify(process.env.QUICKFILE_ACCEPTANCE_BUILD === '1') },
  // Fixture servers share the repo root and can replace Vite's default deps
  // directory while the running app still references its original worker URLs.
  cacheDir: 'node_modules/.cache/quickfile-app-vite',
  // The lazy HTML worker otherwise triggers a second development pre-bundle
  // after the WebView has loaded CodeMirror's shared modules.
  optimizeDeps: { include: ['parse5'] },
  server: {
    port: 1420,
    strictPort: true,
    headers: { 'Content-Security-Policy': framePolicy },
    watch: { ignored: ['**/.cache/**', '**/src-tauri/target/**', '**/test-results/**'] },
  },
  build: { target: 'safari16', manifest: true,minify:'oxc',
    // Native ESM/dynamic imports work without this preload-hint polyfill on
    // supported WK. Timing still includes every actual startup import.
    modulePreload:{polyfill:false},rollupOptions: { output:{
      // With two HTML entries, shared imports must not pull the app bootstrap into preflight.
      manualChunks: includePreflight ? undefined : shellChunk,
      minify:{compress:{target:'safari16',treeshake:{propertyReadSideEffects:'always'}},mangle:true},
    },input: includePreflight
    ? { main:'index.html', preflight: 'scripts/preflight.html' }
    : { main:'index.html' } } },
  plugins: [minifyShell(), {
    // Keep static SVG markup in the HTML entry, outside the startup JS bundle.
    name: 'quickfile-icon-templates',
    apply: 'build',
    config: () => ({ define: { 'import.meta.env.QF_ICON_TEMPLATES': 'true' } }),
    async transformIndexHtml() {
      const dir = 'src/assets/icons';
      const files = (await readdir(dir)).filter(file => file.endsWith('.svg')).sort();
      return Promise.all(files.map(async file => ({
        tag: 'template', attrs: { id: 'qf-icon-' + file.slice(0, -4) },
        children: (await readFile(`${dir}/${file}`, 'utf8')).trim(),
        injectTo: 'body' as const,
      })));
    },
  },{ name: 'exclude-preflight-fixtures-from-release', apply: 'build', async closeBundle() {
    if (!includePreflight) await rm('dist/samples', { recursive: true, force: true });
  } }],
  worker: { format: 'es' },
  test: { include: ['tests/**/*.test.ts'] },
});
