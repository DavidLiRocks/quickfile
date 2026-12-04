import {open,lstat,readFile,unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

// One isolated candidate appdata directory has one external driver. A stale
// lock is evidence to inspect; never guess that its PID is safe to steal.
export async function acquireCandidateLock(dataRoot,candidate){
 const file=path.join(dataRoot,'.m03-5-driver.lock'),owner=randomUUID();
 const handle=await open(file,'wx',0o600),identity=await handle.stat();
 try{await handle.writeFile(JSON.stringify({owner,pid:process.pid,identifier:candidate.identifier,executableSha256:candidate.executableSha256})+'\n');await handle.sync();}
 catch(error){await handle.close();await unlink(file);throw error;}
 let released=false;
 return{file,owner,async release(){
  if(released)return{alreadyReleased:true};
  try{
   const actual=await lstat(file),receipt=JSON.parse(await readFile(file,'utf8'));
   if(actual.dev!==identity.dev||actual.ino!==identity.ino||receipt.owner!==owner)throw Error('Candidate driver lock ownership changed; preserve lock');
   await unlink(file);released=true;return{released:true,owner};
  }finally{await handle.close();}
 }};
}
