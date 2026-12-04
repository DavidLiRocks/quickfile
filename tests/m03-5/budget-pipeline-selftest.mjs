import {mkdtemp,mkdir,writeFile,readFile,cp} from 'node:fs/promises';import {tmpdir} from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
const root=path.resolve(import.meta.dirname,'../..'),hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const out=path.join(root,'docs/0.3/implementation/m03-5-attachments',new Date().toISOString().replaceAll(/[:.]/g,'-')+'-budget-audit-selftest');await mkdir(out,{recursive:true});const cases=[];
for(const name of ['manual-entry-positive','root-missing','empty-graph','external-entry','missing-import','missing-css','missing-js','stale-sha','diagram-entry-missing','diagram-entire-group-missing','diagram-file-missing','diagram-sha-missing','diagram-graph-missing']){
 const temporary=await mkdtemp(path.join(tmpdir(),'quickfile-m03-5-budget-test-'));await mkdir(path.join(temporary,'dist/.vite'),{recursive:true});
 const lock=Buffer.from('{}'),script=Buffer.from('export const message="Actual nonzero emitted shell JavaScript";'),css=Buffer.from('body{color:black}');
 await writeFile(path.join(temporary,'package-lock.json'),lock);await writeFile(path.join(temporary,'dist/shell.js'),script);await writeFile(path.join(temporary,'dist/shell.css'),css);
 await mkdir(path.join(temporary,'dist/runtime'),{recursive:true});
 const extra={'diagram.js':Buffer.from('export const diagram=1;'),'dot.worker.js':Buffer.from('self.onmessage=()=>{};'),'runtime/diagram-runner.js':Buffer.from('export const offlineDiagramRunner=1;')};
 for(const [name,bytes]of Object.entries(extra))await writeFile(path.join(temporary,'dist',name),bytes);
 const graph={generated:{file:'shell.js',css:['shell.css']},'src/renderers/diagrams/index.ts':{file:'diagram.js',imports:['dot']},dot:{src:'src/renderers/diagrams/dot.worker.ts',file:'dot.worker.js'}};
 if(name==='diagram-graph-missing'){delete graph['src/renderers/diagrams/index.ts'];delete graph.dot;}

 let html='<script type="module" src="/shell.js"></script>';
 if(name==='root-missing')html='<script type="module" src="/missing.js"></script>';
 if(name==='external-entry')html='<script type="module" src="https://example.com/shell.js"></script>';
 if(name==='missing-import')graph.generated.imports=['missing'];
 if(name==='missing-css')graph.generated.css=['missing.css'];
 const assets=[{path:'shell.js',bytes:script.length,sha256:hash(script)},{path:'shell.css',bytes:css.length,sha256:hash(css)}];
 for(const [path,bytes]of Object.entries(extra))assets.push({path,bytes:bytes.length,sha256:hash(bytes)});
 if(name==='diagram-entry-missing')assets.splice(assets.findIndex(asset=>asset.path==='diagram.js'),1);
 if(name==='diagram-entire-group-missing')assets.splice(2);
 if(name==='diagram-file-missing')await (await import('node:fs/promises')).unlink(path.join(temporary,'dist/diagram.js'));
 if(name==='diagram-sha-missing')delete assets.find(asset=>asset.path==='diagram.js').sha256;
 if(name==='missing-js')assets.shift();if(name==='stale-sha')assets[0].sha256='a'.repeat(64);
 await writeFile(path.join(temporary,'dist/index.html'),html);await writeFile(path.join(temporary,'dist/.vite/manifest.json'),JSON.stringify(name==='empty-graph'?{}:graph));await writeFile(path.join(temporary,'dist/offline-assets.json'),JSON.stringify({lockSha256:hash(lock),assets}));
 const result=spawnSync(process.execPath,[path.join(root,'scripts/budget-report.mjs')],{cwd:temporary,encoding:'utf8'});const expected=name==='manual-entry-positive'?0:1;
 let report=null;try{report=JSON.parse(await readFile(path.join(temporary,'test-results/budget.json'),'utf8'));}catch{/* Negative cases must not emit a passing receipt. */}
 const passed=(expected===0?result.status===0&&report.shell.gzipBytes>0&&report.shell.files.length===1:result.status!==0&&report===null);
 const archive=path.join(out,name);await cp(temporary,archive,{recursive:true});cases.push({name,status:result.status,expected,passed,stdout:result.stdout,stderr:result.stderr,report});
}
await writeFile(path.join(out,'result.json'),JSON.stringify({cases,passed:cases.every(test=>test.passed),source:['scripts/budget-report.mjs','scripts/budget-graph.mjs','scripts/release.mjs'].map(file=>({path:file}))},null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({out,passed:cases.every(test=>test.passed)}));if(cases.some(test=>!test.passed))process.exitCode=1;
