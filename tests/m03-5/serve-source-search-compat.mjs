import {build} from 'vite';
import {createServer} from 'node:http';
import {mkdtemp,readFile,cp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const out=await mkdtemp(path.join(tmpdir(),'quickfile-source-search-compat-'));
await build({configFile:false,publicDir:false,worker:{format:'es'},define:{__QUICKFILE_ACCEPTANCE__:'false'},build:{outDir:out,target:'safari16',modulePreload:{polyfill:false},rollupOptions:{input:'tests/workspace/fixture.html'}}});
if(process.env.QF_SEARCH_COMPAT_OUT){await cp(out,path.join(process.env.QF_SEARCH_COMPAT_OUT,'frontend'),{recursive:true});await writeFile(path.join(process.env.QF_SEARCH_COMPAT_OUT,'fixture-executed.ts'),await readFile('tests/workspace/fixture.ts'));}
const server=createServer(async(req,res)=>{try{const f=path.resolve(out,'.'+new URL(req.url,'http://invalid').pathname);if(!f.startsWith(out+path.sep))throw Error('outside');res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css'})[path.extname(f)]??'application/octet-stream');res.end(await readFile(f));}catch{res.statusCode=404;res.end();}});
server.listen(1479,'127.0.0.1');const stop=()=>server.close(()=>process.exit(0));process.once('SIGTERM',stop);process.once('SIGINT',stop);
