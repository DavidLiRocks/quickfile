/** Keep the exact static startup closure together so gzip can share its
 * dictionary. Dynamic locale/renderer/engine imports never enter this group. */
export function shellChunk(id:string,metadata:{getModuleInfo(id:string):{importers:readonly string[]}|null}):string|undefined {
  const entry=(value:string)=>value.replace(/\?.*$/,'').endsWith('/src/main.ts');
  function startup(module:string,seen:Set<string>):boolean{
    if(entry(module))return true;if(seen.has(module))return false;seen.add(module);
    return(metadata.getModuleInfo(module)?.importers??[]).some(parent=>startup(parent,new Set(seen)));
  }
  return startup(id,new Set())?'shell':undefined;
}
