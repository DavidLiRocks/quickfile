import {readFile,writeFile,mkdir,cp,readdir,lstat,readlink} from 'node:fs/promises';import path from 'node:path';import {createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';
import {sealPreviewGate} from './seal-preview-gate.mjs';
import {freezeSource} from './freeze-source.mjs';
const receiptFile=process.argv[2];if(!receiptFile)throw Error('seal-candidate.mjs OFFICIAL_BUILD_RECEIPT');
const root=path.resolve(import.meta.dirname,'../..'),receipt=JSON.parse(await readFile(receiptFile));
if(receipt.buildMode!=='release'||receipt.features.some(feature=>/test|wdio/i.test(feature)))throw Error('Production release required');
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const out=path.join(root,'docs/0.3/implementation/m03-5-attachments',new Date().toISOString().replaceAll(/[:.]/g,'-')+'-sealed-candidate');await mkdir(out,{recursive:true});
const source=await freezeSource(path.join(out,'production-inputs'));
if(source.releaseSourceFingerprint!==receipt.sourceFingerprint)throw Error('Current production source differs from the official build receipt');
await cp(path.dirname(path.resolve(receiptFile)),path.join(out,'official'),{recursive:true,preserveTimestamps:true});
const previewGate=await sealPreviewGate(path.join(out,'official/preview-regressions.json'),path.join(out,'preview-gate'));if(previewGate.missing)throw Error('New candidate preview gate source is incomplete');
const actualReceipt=JSON.parse(await readFile(path.join(out,'official/build-receipt.json')));
const artifactFiles=[];async function inventory(directory,relative=''){for(const name of(await readdir(path.join(directory,relative))).sort()){const file=path.join(relative,name),full=path.join(directory,file),stat=await lstat(full);if(stat.isDirectory())await inventory(directory,file);else if(stat.isSymbolicLink())artifactFiles.push({path:file,link:await readlink(full)});else if(stat.isFile()){const bytes=await readFile(full);artifactFiles.push({path:file,bytes:bytes.length,sha256:sha256(bytes)});}else throw Error('Unsupported artifact file');}}
await inventory(path.join(out,'official'));
const validationFiles=execFileSync('rg',['--files','tests/m03-5'],{cwd:root,encoding:'utf8'}).trim().split('\n');validationFiles.push('tests/acceptance/performance/coalition.c','tests/m03-0/scale-fixtures.mjs','tests/acceptance/performance/fixtures.mjs','tests/pdf/samples.ts');
const validation=[];for(const file of[...new Set(validationFiles)].sort()){const bytes=await readFile(path.join(root,file));const destination=path.join(out,'validation-inputs',file);await mkdir(path.dirname(destination),{recursive:true});await writeFile(destination,bytes,{flag:'wx'});validation.push({path:file,bytes:bytes.length,sha256:sha256(bytes)});}
const manifest={sealedAt:new Date().toISOString(),sourceFingerprint:receipt.sourceFingerprint,sourceSnapshot:'production-inputs',officialBuildReceipt:'official/build-receipt.json',officialReceiptSha256:sha256(await readFile(path.join(out,'official/build-receipt.json'))),artifacts:artifactFiles,validation,previewRegression:actualReceipt.previewRegression,performanceStatus:'not-started; actual console visibility/focus must be checked per endpoint; all measurements bind exact isolated release executable and explicit config differences',scope:'complete official app/appex/dmg/dist/locks+all actual production source and separately bound validation driver inputs; originals and manifests unchanged'};
await writeFile(path.join(out,'sealed-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({out,sourceFingerprint:receipt.sourceFingerprint,artifactFiles:artifactFiles.length,validationFiles:validation.length}));
