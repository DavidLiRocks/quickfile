import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pdfSample} from '../pdf/samples.ts';
const hash=b=>createHash('sha256').update(b).digest('hex');
function text(bytes,lines){
 let seed=0x03451eed;const rows=[];let remaining=bytes-(lines-1);
 for(let i=0;i<lines;i++){
  const size=Math.floor(remaining/(lines-i));seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
  const prefix=`Line ${String(i+1).padStart(5,'0')} value ${seed>>>0} `;
  rows.push((prefix+'abcdefghijklmnopqrstuvwxyz'.repeat(Math.ceil(size/26))).slice(0,size));remaining-=size;
 }
 const value=Buffer.from(rows.join('\n'));if(value.length!==bytes||value.toString().split('\n').length!==lines)throw Error('LIMIT_TEXT_INVARIANT');return value;
}
export async function limitFixture(id){
 if(!['limit-bytes','limit-lines','limit-pdf'].includes(id))throw Error('Unknownfixedcapacityfixture');
 const root=await mkdtemp(path.join(tmpdir(),'quickfile-m03-limit-'));let bytes,metadata;
 if(id==='limit-pdf'){
  // Reuse the real 1000-page generator. Add only a passive comment immediately
  // before xref, adjusting startxref; existing object offsets remain unchanged.
  const base=Buffer.from(pdfSample({pages:1000,padding:104000,outline:true})),tail=/startxref\n(\d+)\n%%EOF\n$/.exec(base.toString('ascii'));
  if(!tail)throw Error('PDF_XREF_REQUIRED');const xref=Number(tail[1]),target=100*1024*1024;
  let padding=target-base.length;
  for(let i=0;i<4;i++)padding=target-base.length-(String(xref+padding).length-tail[1].length);
  if(padding<2)throw Error('PDF_PADDING_BOUND');
  const ending=Buffer.from(base.subarray(xref).toString('ascii').replace(/startxref\n\d+\n%%EOF\n$/,`startxref\n${xref+padding}\n%%EOF\n`));
  bytes=Buffer.concat([base.subarray(0,xref),Buffer.from('%'+'p'.repeat(padding-2)+'\n'),ending]);
  if(bytes.length!==target||bytes.subarray(xref+padding,xref+padding+5).toString()!=='xref\n')throw Error('LIMIT_PDF_INVARIANT');
  metadata={kind:'pdf',pages:1000,generator:'tests/pdf/samples.ts::pdfSample({pages:1000,padding:104000,outline:true})',baseSha256:hash(base),passiveXrefCommentBytes:padding,startxref:xref+padding};
 }else{
  const lines=id==='limit-lines'?50000:10000,size=id==='limit-lines'?1024*1024:5*1024*1024;
  bytes=text(size,lines);metadata={kind:'text',logicalLines:lines,seed:'0x03451eed',boundary:id==='limit-lines'?'exact50000logical-lines;1MiB':'exact5MiB;10000normallysegmentedlines'};
 }
 const file=path.join(root,id+(id==='limit-pdf'?'.pdf':'.txt'));await writeFile(file,bytes,{flag:'wx'});
 const manifest={schemaVersion:1,id,file,bytes:bytes.length,sha256:hash(bytes),...metadata,scope:'fixedofflinecapacityinput;notMarkdowncomplexitybudgetexception;firstscreenonly/fullscrollandcancelunverified'};
 await writeFile(path.join(root,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});return manifest;
}
