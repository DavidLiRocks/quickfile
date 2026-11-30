import { readFile, writeFile, stat, mkdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
const manifest = JSON.parse(await readFile('dist/offline-assets.json','utf8'));
if (manifest.lockSha256 !== createHash('sha256').update(await readFile('package-lock.json')).digest('hex')) {
  throw new Error('Budget report requires a fresh build for the current lockfile. Run npm run build first.');
}
const files = await Promise.all(manifest.assets.map(async asset => ({ path:asset.path, bytes:asset.bytes, gzipBytes:gzipSync(await readFile(`dist/${asset.path}`),{level:9}).length })));
const sum = rows => rows.reduce((n,r)=>n+r.gzipBytes,0);
const graph=JSON.parse(await readFile('dist/.vite/manifest.json','utf8'));
function eager(key,found=new Set()) {const chunk=graph[key];if(!chunk || found.has(chunk.file))return found;found.add(chunk.file);for(const dependency of chunk.imports ?? [])eager(dependency,found);return found;}
const shellKey=graph['index.html']?'index.html':'scripts/preflight.html';
const shellPaths=eager(shellKey),preflightPaths=eager('scripts/preflight.html');
const shell = files.filter(f=>shellPaths.has(f.path) && /\.(?:m?js)$/.test(f.path));
// Conservatively attribute the whole shared entry (including DOMPurify) to diagrams.
const diagramPaths = new Set();
for (const [key, chunk] of Object.entries(graph)) {
  if ((chunk.src ?? key).includes('/diagrams/')) for (const file of eager(key)) diagramPaths.add(file);
}
const diagrams = files.filter(f=>f.path === 'runtime/diagram-runner.js' || /^assets\/dot\.worker.*\.js$/.test(f.path)
  || diagramPaths.has(f.path) || (preflightPaths.has(f.path) && /\.(?:m?js)$/.test(f.path)));
const artifactIndex = process.argv.indexOf('--artifact');
const artifact = artifactIndex >= 0 ? process.argv[artifactIndex+1] : null;
const artifactBytes = artifact ? (await stat(artifact)).size : null;
const report = { measuredAt:new Date().toISOString(), lockSha256:manifest.lockSha256,
  frontend:{bytes:files.reduce((n,f)=>n+f.bytes,0),gzipBytes:sum(files),files:files.length},
  shell:{files:shell,gzipBytes:sum(shell),budgetBytes:200*1024,pass:sum(shell)<=200*1024,scope:`${shellKey} and all eager JS imports; dynamic chunks listed separately`},
  diagrams:{files:diagrams,gzipBytes:sum(diagrams),budgetBytes:8*1024*1024,pass:sum(diagrams)<=8*1024*1024,scope:'runner contains all engines/shared dependencies; DOT WASM embedded in worker; entire shared entry counted conservatively'},
  installer:{path:artifact,bytes:artifactBytes,budgetBytes:25*1024*1024,pass:artifactBytes === null ? null : artifactBytes<=25*1024*1024,status:artifactBytes===null ? 'not measured; no installer supplied' : 'measured'},
  files };
await mkdir('test-results',{recursive:true});
await writeFile('test-results/budget.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,files:undefined},null,2));
if(!report.shell.pass || !report.diagrams.pass || report.installer.pass === false) process.exitCode=1;
