import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {minify} from 'terser';
import type {Plugin} from 'vite';

const sha256=(code:string)=>createHash('sha256').update(code).digest('hex');
const stamp=(code:string)=>({bytes:Buffer.byteLength(code),sha256:sha256(code)});

/** Terser runs on the static shell in renderChunk. Rolldown then applies the
 * configured Safari 16 OXC pass to every chunk, before resolving content hashes.
 * The optional build audit observes bytes; it never rewrites emitted assets. */
export function minifyShell():Plugin{
  const stages=new Map<string,unknown>();
  const key=(chunk:{moduleIds:readonly string[]})=>sha256([...chunk.moduleIds].sort().join('\n'));
  return {
    name:'quickfile-shell-terser-before-oxc',apply:'build',enforce:'post',
    renderChunk:{order:'post',async handler(code,chunk,output){
      const before=stamp(code);
      let after=code;
      if(chunk.name==='shell'){
        if(output.format!=='es')throw Error('SHELL_ESM_REQUIRED');
        const result=await minify(code,{module:true,ecma:2020,safari10:false,
          compress:{passes:2,pure_getters:false,unsafe:false},mangle:{properties:false}});
        if(!result.code)throw Error('SHELL_MINIFIER_EMPTY');
        after=result.code;
      }
      stages.set(key(chunk),{name:chunk.name,placeholderFileName:chunk.fileName,
        modules:[...chunk.moduleIds].sort(),beforeRenderChunk:before,
        terser:chunk.name==='shell'?stamp(after):null,beforeFinalOxc:stamp(after)});
      return chunk.name==='shell'?{code:after,map:null}:null;
    }},
    async generateBundle(_options,bundle){
      if(!process.env.QUICKFILE_MINIFY_AUDIT)return;
      const chunks=Object.values(bundle).filter(item=>item.type==='chunk').map(chunk=>({
        renderChunk:stages.get(key(chunk)),fileName:chunk.fileName,emitted:stamp(chunk.code),
        imports:chunk.imports,dynamicImports:chunk.dynamicImports,
      }));
      if(chunks.some(chunk=>!chunk.renderChunk))throw Error('MINIFIER_AUDIT_STAGE_MISSING');
      await writeFile(process.env.QUICKFILE_MINIFY_AUDIT,JSON.stringify({schemaVersion:1,
        sequence:['renderChunk shell Terser 5.51.4 (other chunks unchanged)',
          'Rolldown OXC all chunks, Safari 16, propertyReadSideEffects always',
          'bundler resolves content hashes and filenames','read-only generateBundle audit'],
        note:'renderChunk names contain hash placeholders; final hashes also include resolved imports. No asset mutation or post-write minification.',chunks},null,2)+'\n',{flag:'wx'});
    },
  };
}
