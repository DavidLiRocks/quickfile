/** Actual emitted HTML is the authority for entrypoints. Some chunking modes
 * emit a manual entry under a generated manifest key without isEntry metadata. */
export function htmlEntries(html,graph){
 const sources=[...html.matchAll(/<script\b(?=[^>]*\btype=["']module["'])(?=[^>]*\bsrc=["']([^"']+)["'])[^>]*>/g)].map(match=>match[1].replace(/^\/(?!\/)/,''));
 if(!sources.length)throw Error('BUDGET_NO_MODULE_ENTRY');
 return sources.map(source=>{if(/^(?:[a-z]+:|\/\/)/i.test(source)||source.split('/').includes('..')||source.includes('?')||source.includes('#'))throw Error('BUDGET_EXTERNAL_OR_INVALID_ENTRY:'+source);const matches=Object.entries(graph).filter(([,chunk])=>chunk.file===source);if(matches.length!==1)throw Error('BUDGET_ENTRY_GRAPH_MISMATCH:'+source);return matches[0][0];});
}
export function eagerFiles(keys,graph,includeAssets=false){
 const found=new Set(),visited=new Set();
 function visit(key){if(visited.has(key))return;visited.add(key);const chunk=graph[key];if(!chunk||typeof chunk.file!=='string')throw Error('BUDGET_MISSING_GRAPH_NODE:'+key);found.add(chunk.file);for(const asset of [...(chunk.css??[]),...(chunk.assets??[])]){if(typeof asset!=='string')throw Error('BUDGET_INVALID_STATIC_ASSET');if(includeAssets)found.add(asset);}for(const dependency of chunk.imports??[])visit(dependency);}
 for(const key of keys)visit(key);return found;
}
export function assertAssets(paths,assets){
 if(!paths.size||!assets.length)throw Error('BUDGET_EMPTY_ASSET_GRAPH');
 for(const file of paths){const matching=assets.filter(asset=>asset.path===file);if(matching.length!==1||matching[0].bytes<=0||!/^[a-f0-9]{64}$/.test(matching[0].sha256??''))throw Error('BUDGET_ENTRY_ASSET_MISSING:'+file);}
}
export function validateReleaseBudget(report){
 const group=(value,budget)=>{if(!value?.pass||value.budgetBytes!==budget||!Array.isArray(value.files)||!value.files.length||!(value.gzipBytes>0)||value.gzipBytes>budget)throw Error('RELEASE_BUDGET_INCOMPLETE');const paths=new Set();let sum=0;for(const file of value.files){if(paths.has(file.path)||!(file.bytes>0)||!(file.gzipBytes>0)||!/^[a-f0-9]{64}$/.test(file.sha256??''))throw Error('RELEASE_BUDGET_ASSET_INVALID');paths.add(file.path);sum+=file.gzipBytes;}if(sum!==value.gzipBytes)throw Error('RELEASE_BUDGET_SUM_MISMATCH');return paths;};
 group(report.shell,200*1024);const diagrams=group(report.diagrams,8*1024*1024);
 if(report.diagrams.closureComplete!==true||!report.diagrams.graphKeys?.length||!Array.isArray(report.diagrams.requiredPaths)||!report.diagrams.requiredPaths.length||report.diagrams.requiredPaths.some(path=>!diagrams.has(path))||!diagrams.has('runtime/diagram-runner.js')||![...diagrams].some(path=>/(?:^|\/)dot\.worker[-.].*js$/.test(path)))throw Error('RELEASE_DIAGRAM_CLOSURE_INVALID');
 if(report.installer?.pass!==true||!(report.installer.bytes>0)||report.installer.bytes>25*1024*1024||report.installer.budgetBytes!==25*1024*1024)throw Error('RELEASE_INSTALLER_BUDGET_INVALID');
}
