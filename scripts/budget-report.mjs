import { readFile, writeFile, stat, mkdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import {htmlEntries,eagerFiles,assertAssets} from './budget-graph.mjs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';
const { values: { artifact, dist, output } } = parseArgs({ options: {
  artifact: { type:'string' },
  dist: { type:'string', default:'dist' },
  output: { type:'string', default:'test-results/budget.json' },
} });
const manifest = JSON.parse(await readFile(path.join(dist,'offline-assets.json'),'utf8'));
if (manifest.lockSha256 !== createHash('sha256').update(await readFile('package-lock.json')).digest('hex')) {
  throw new Error('Budget report requires a fresh build for the current lockfile. Run npm run build first.');
}
const files = await Promise.all(manifest.assets.map(async asset => {
  if(typeof asset.path!=='string'||asset.path.startsWith('/')||asset.path.split('/').includes('..')||asset.path.includes('\\'))throw Error('BUDGET_INVALID_ASSET_PATH');
  const bytes=await readFile(path.join(dist,asset.path)),sha256=createHash('sha256').update(bytes).digest('hex');
  if(bytes.length!==asset.bytes||sha256!==asset.sha256)throw Error('BUDGET_STALE_ASSET:'+asset.path);
  return {path:asset.path,bytes:bytes.length,sha256,gzipBytes:gzipSync(bytes,{level:9}).length};
}));
const sum = rows => rows.reduce((n,r)=>n+r.gzipBytes,0);
const graph=JSON.parse(await readFile(path.join(dist,'.vite/manifest.json'),'utf8'));
function eager(key){return eagerFiles([key],graph);}
const shellKey='index.html';
const entryKeys=htmlEntries(await readFile(path.join(dist,'index.html'),'utf8'),graph);
const shellPaths=eagerFiles(entryKeys,graph),referencedAssets=eagerFiles(entryKeys,graph,true);
const preflightPaths=graph['scripts/preflight.html']?eager('scripts/preflight.html'):new Set();
const shell = files.filter(f=>shellPaths.has(f.path) && /\.(?:m?js)$/.test(f.path));
assertAssets(referencedAssets,files);
if(!shell.length)throw Error('BUDGET_NO_EAGER_JAVASCRIPT');
// Every declared diagram node and its static assets must close over the actual
// offline inventory before filtering/summing; absent groups cannot sum to zero.
const diagramKeys=Object.keys(graph).filter(key=>(graph[key].src??key).includes('/diagrams/'));
if(!diagramKeys.length||!diagramKeys.some(key=>(graph[key].src??key).endsWith('/diagrams/dot.worker.ts')))throw Error('BUDGET_DIAGRAM_ROLE_MISSING');
const diagramModulePaths=eagerFiles(diagramKeys,graph),diagramPaths=eagerFiles(diagramKeys,graph,true);
diagramPaths.add('runtime/diagram-runner.js');
for(const file of preflightPaths)diagramPaths.add(file);
assertAssets(diagramPaths,files);
const diagrams=files.filter(file=>diagramPaths.has(file.path));
if(!diagrams.length||!diagramModulePaths.size||sum(diagrams)<=0)throw Error('BUDGET_EMPTY_DIAGRAM_GROUP');
const artifactBytes = artifact ? (await stat(artifact)).size : null;
const report = { measuredAt:new Date().toISOString(), lockSha256:manifest.lockSha256,
  frontend:{bytes:files.reduce((n,f)=>n+f.bytes,0),gzipBytes:sum(files),files:files.length},
  shell:{files:shell,gzipBytes:sum(shell),budgetBytes:200*1024,pass:sum(shell)<=200*1024,entryKeys,referencedAssets:files.filter(file=>referencedAssets.has(file.path)&&!shellPaths.has(file.path)),scope:`${shellKey} and all eager JS imports; separately bound assets include CSS and lazy worker URLs, not eagerly executed modules`},
  diagrams:{files:diagrams,graphKeys:diagramKeys,closureComplete:true,requiredPaths:[...diagramPaths].sort(),gzipBytes:sum(diagrams),budgetBytes:8*1024*1024,pass:sum(diagrams)<=8*1024*1024,scope:'runner contains all engines/shared dependencies; DOT WASM embedded in worker; entire shared entry counted conservatively'},
  installer:{path:artifact ?? null,bytes:artifactBytes,budgetBytes:25*1024*1024,pass:artifactBytes === null ? null : artifactBytes<=25*1024*1024,status:artifactBytes===null ? 'not measured; no installer supplied' : 'measured'},
  files };
await mkdir(path.dirname(output),{recursive:true});
await writeFile(output,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,files:undefined},null,2));
if(!report.shell.pass || !report.diagrams.pass || report.installer.pass === false) process.exitCode=1;
