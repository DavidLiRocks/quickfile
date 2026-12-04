import { mkdir, cp, readFile, writeFile } from 'node:fs/promises';
import { build } from 'vite';
import './generate-fixtures.mjs';
import './licenses.mjs';
const sequence = await readFile('src/vendor/sequence-diagram.js', 'utf8');
await writeFile('src/vendor/sequence-loader.js', `// Generated from unmodified BSD-licensed sequence-diagram.js. No eval.\nexport function loadSequence(Raphael, _) { const module = {exports: {}}; let exports = module.exports;\n${sequence}\nreturn module.exports; }\n`);
await mkdir('public/pdf', { recursive: true });
for (const name of ['cmaps', 'standard_fonts', 'wasm']) {
  await cp(`node_modules/pdfjs-dist/${name}`, `public/pdf/${name}`, { recursive: true });
}
await build({
  configFile: false, publicDir: false,
  build: {
    outDir: 'public/runtime', emptyOutDir: true, target: 'safari16',
    lib: { entry: 'src/renderers/diagrams/runner.ts', name: 'QuickFileDiagramRunner', formats: ['iife'], fileName: () => 'diagram-runner.js' },
  },
});
if (process.env.QUICKFILE_PREFLIGHT === '1') {
  await build({ configFile: false, publicDir: false, build: {
    outDir: 'public/runtime', emptyOutDir: false, target: 'safari16',
    lib: { entry: 'src/renderers/html/bridge.ts', name: 'QuickFileHtmlBridge', formats: ['iife'], fileName: () => 'html-bridge.js' },
  }});
}
await build({ configFile: false, publicDir: false, build: {
  outDir: 'public/runtime', emptyOutDir: false, target: 'safari16',
  lib: { entry: 'src/renderers/html/product-bridge-runner.ts', name: 'QuickFileHtmlProductBridge', formats: ['iife'], fileName: () => 'html-product-bridge.js' },
}});
