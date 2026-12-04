import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { materializeScale, verifyScale } from './scale-fixtures.mjs';
const out = path.join('docs/0.3/implementation/m03-0-attachments',`${new Date().toISOString().replaceAll(/[:.]/g,'-')}-scale-preparation`);
await mkdir(out);
const reports=[];
for (const count of [20,1000,10000]) {
  const receipt=await materializeScale(count);
  try { const verified=await verifyScale(receipt); await writeFile(path.join(out,`${receipt.id}-manifest.json`),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'}); reports.push({...verified,cleanedUp:true}); }
  finally { await rm(receipt.root,{recursive:true,force:true}); }
}
await writeFile(path.join(out,'report.json'),JSON.stringify({status:'fixture-preparation-only-no-product-performance',reports},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({out,reports},null,2));
