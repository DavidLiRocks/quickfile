import {defineConfig} from 'vite';
import path from 'node:path';
import {minifyShell} from '../../../scripts/minify-shell';
const entry=path.join(import.meta.dirname,'entry.ts');
export default defineConfig({root:import.meta.dirname,publicDir:path.resolve(import.meta.dirname,'../../../public'),cacheDir:process.env.QF_M03_5_CACHE,
  plugins:[minifyShell()],define:{__QUICKFILE_ACCEPTANCE__:'false'},build:{target:'safari16',manifest:true,minify:'oxc',modulePreload:{polyfill:false},rollupOptions:{output:{minify:{compress:{target:'safari16',treeshake:{propertyReadSideEffects:'always'}},mangle:true},manualChunks(id,meta){function startup(value:string,seen=new Set<string>()):boolean{if(value===entry)return true;if(seen.has(value))return false;seen.add(value);return(meta.getModuleInfo(value)?.importers??[]).some(parent=>startup(parent,new Set(seen)));}return startup(id)?'shell':undefined;}}}},worker:{format:'es'}});
