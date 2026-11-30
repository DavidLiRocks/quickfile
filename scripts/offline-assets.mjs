import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
const root = 'dist';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const mime = { '.js':'text/javascript', '.mjs':'text/javascript', '.html':'text/html', '.css':'text/css', '.wasm':'application/wasm', '.bcmap':'application/octet-stream', '.ttf':'font/ttf', '.pfb':'application/x-font-type1', '.pdf':'application/pdf', '.json':'application/json' };
async function walk(dir) { return (await Promise.all((await readdir(dir)).map(async name => { const file=path.join(dir,name); return (await stat(file)).isDirectory() ? walk(file) : [file]; }))).flat(); }
const files = (await walk(root)).filter(file => !file.endsWith('/offline-assets.json')).sort();
const pkg = JSON.parse(await readFile('package.json','utf8'));
const source = file => file.startsWith('pdf/') || file.includes('pdf.worker') ? `pdfjs-dist@${pkg.dependencies['pdfjs-dist']}` : file === 'runtime/diagram-runner.js' ? 'locked diagram engines; see third-party-notices.json' : 'Fast File build / package-lock.json';
const assets = await Promise.all(files.map(async file => { const bytes = await readFile(file); const relative = path.relative(root,file).replaceAll(path.sep,'/'); return { path:relative, source:source(relative), purpose: relative.startsWith('samples/') ? 'preflight fixture' : relative.startsWith('pdf/') ? 'PDF offline support' : 'application runtime', mime:mime[path.extname(file)] ?? 'application/octet-stream', bytes:bytes.length, sha256:hash(bytes), required:!relative.startsWith('samples/') }; }));
if (process.argv.includes('--verify')) {
  const saved = JSON.parse(await readFile(`${root}/offline-assets.json`,'utf8'));
  if(saved.lockSha256 !== hash(await readFile('package-lock.json'))) throw new Error('OFFLINE_LOCK_MISMATCH');
  if (JSON.stringify(saved.assets) !== JSON.stringify(assets)) throw new Error('OFFLINE_MANIFEST_MISMATCH');
  // Vite's dependency graph is the source of truth for hashed JS/CSS references.
  const graph = JSON.parse(await readFile(`${root}/.vite/manifest.json`,'utf8'));
  const known = new Set(assets.map(a => a.path));
  for (const [key,value] of Object.entries(graph)) if(value.isEntry && key.endsWith('.html') && !known.has(key)) throw new Error(`MISSING_HTML_ENTRY:${key}`);
  for (const value of Object.values(graph)) for (const file of [value.file,...value.css ?? [],...value.assets ?? []]) if (!known.has(file)) throw new Error(`MISSING_RUNTIME_REFERENCE:${file}`);
  for (const value of Object.values(graph)) for (const key of [...value.imports ?? [],...value.dynamicImports ?? []]) if(!graph[key]) throw new Error(`MISSING_CHUNK_GRAPH:${key}`);
  const categories = ['pdf/cmaps/','pdf/standard_fonts/','pdf/wasm/','runtime/diagram-runner.js','runtime/html-product-bridge.js'];
  if (graph['scripts/preflight.html']) categories.push('runtime/html-bridge.js');
  for (const category of categories) if(!assets.some(a=>category.endsWith('/') ? a.path.startsWith(category) : a.path === category)) throw new Error(`MISSING_CATEGORY:${category}`);
  console.log(`Verified ${assets.length} offline files and their SHA-256 hashes.`);
} else {
  await writeFile(`${root}/offline-assets.json`,JSON.stringify({ version:1, lockSha256:hash(await readFile('package-lock.json')), dependencies:pkg.dependencies, assets },null,2)+'\n');
  console.log(`Wrote ${assets.length} offline assets.`);
}
