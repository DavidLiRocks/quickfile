import type { EngineId } from './contracts';
export function routeDiagram(language:string,source:string):EngineId | null {
  const word=language.trim().split(/\s+/,1)[0].toLowerCase();
  if(['mermaid','dot','flow','sequence'].includes(word)) return word as EngineId;
  if(word==='graphviz') return 'dot';
  if(word==='sequence-diagram') return 'sequence';
  if(word!=='flowchart') return null;
  const first=source.replace(/^\uFEFF/,'').split(/\r?\n/).map(line=>line.trim()).find(line=>line && !/^(?:%%|\/\/|#)/.test(line));
  if(!first) return null;
  if(/^(?:flowchart|graph)\b/i.test(first)) return 'mermaid';
  if(/^[\w]+\s*=>\s*(?:start|end|operation|condition|inputoutput|subroutine)\s*:/i.test(first)) return 'flow';
  return null;
}
