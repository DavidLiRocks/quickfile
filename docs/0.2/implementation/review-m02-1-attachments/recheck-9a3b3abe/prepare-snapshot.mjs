import { build } from 'vite';
import { mkdir, cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '../../../../..');
const sequence = await readFile(path.join(root, 'src/vendor/sequence-diagram.js'), 'utf8');
await writeFile(path.join(root, 'src/vendor/sequence-loader.js'), `// Generated from unmodified BSD-licensed sequence-diagram.js. No eval.\nexport function loadSequence(Raphael, _) { const module = {exports: {}}; let exports = module.exports;\n${sequence}\nreturn module.exports; }\n`);
await mkdir(path.join(root, 'public/pdf'), { recursive: true });
for (const name of ['cmaps', 'standard_fonts', 'wasm']) await cp(path.join(root, `node_modules/pdfjs-dist/${name}`), path.join(root, `public/pdf/${name}`), { recursive: true });
for (const [entry, name, file] of [
  ['src/renderers/diagrams/runner.ts', 'FastFileDiagramRunner', 'diagram-runner.js'],
  ['src/renderers/html/product-bridge-runner.ts', 'FastFileHtmlProductBridge', 'html-product-bridge.js'],
]) await build({ configFile: false, root, cacheDir: path.join(root, '.review-vite-cache'), publicDir: false,
  build: { outDir: 'public/runtime', emptyOutDir: false, target: 'safari16',
    lib: { entry, name, formats: ['iife'], fileName: () => file } } });
