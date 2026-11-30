import { dot } from '@viz-js/lang-dot';
import type { SyntaxNode } from '@lezer/common';
import { validateInput, validateModel, type DiagramModel } from './contracts';

export function parseDot(source: string): DiagramModel {
  validateInput(source);
  const tree = dot().language.parser.parse(source);
  const nodes = new Set<string>(), clusters = new Map<string, Set<string>>();
  const edges: string[] = [];
  const strictEdges = new Set<string>();
  const header=tree.topNode.getChild('Header');
  const strict=!!header?.getChild('strict'), undirected=header?.getChild('Graphtype')?.getChild('graph') !== null;
  function children(n: SyntaxNode) { const list: SyntaxNode[] = []; for(let c=n.firstChild;c;c=c.nextSibling) list.push(c); return list; }
  function text(n: SyntaxNode) { return source.slice(n.from, n.to); }
  function identifier(n:SyntaxNode):string {
    if(n.name==='ConcatString') return children(n).filter(c=>c.name==='String').map(identifier).join('');
    const raw=text(n);
    return n.name==='String' ? raw.slice(1,-1).replace(/\\\r?\n/g,'').replace(/\\(["\\])/g,'$1') : raw;
  }
  function id(n: SyntaxNode) {
    const name = children(n).find(c => ['Name','String','Number','ConcatString','HTMLString'].includes(c.name));
    if (!name) throw new Error('DOT_MODEL_CONTRACT');
    return identifier(name);
  }
  function walk(n: SyntaxNode): Set<string> {
    if (n.type.isError) throw new Error('DOT_SYNTAX');
    if (n.name === 'Attribute') {
      const name = children(n).find(c => c.name === 'AttributeName');
      if (name && /^(?:image|imagepath|shapefile|href|url|.*href|.*url|fontpath|stylesheet)$/i.test(id(name))) throw new Error('DIAGRAM_ACTIVE_CONTENT');
      if (/<\s*(?:IMG|SCRIPT)\b/i.test(text(n))) throw new Error('DIAGRAM_ACTIVE_CONTENT');
    }
    if (n.name === 'Node') { const key = id(n); nodes.add(key); if(nodes.size>200)throw new Error('DIAGRAM_MODEL_LIMIT');for (const c of children(n)) walk(c); return new Set([key]); }
    if (n.name === 'EdgeStatement') {
      const groups = children(n).filter(c => ['Node','Subgraph'].includes(c.name)).map(walk);
      for (let i = 1; i < groups.length; i++) for (const a of groups[i-1]) for(const b of groups[i]) {
        const edge=JSON.stringify(undirected ? [a,b].sort() : [a,b]);
        if(strict) strictEdges.add(edge); else edges.push(edge);
        if ((strict ? strictEdges.size : edges.length) > 400) throw new Error('DIAGRAM_MODEL_LIMIT');
      }
      for(const c of children(n).filter(c => !['Node','Subgraph'].includes(c.name))) walk(c);
      return new Set(groups.flatMap(s => [...s]));
    }
    const found = new Set(children(n).flatMap(c => [...walk(c)]));
    if (n.name === 'Subgraph') {
      const header = children(n).find(c => c.name === 'SubgraphHeader');
      const key = header ? id(header) : `anonymous:${n.from}`;
      const existing = clusters.get(key) ?? new Set<string>();
      for(const item of found) existing.add(item); clusters.set(key, existing); return existing;
    }
    return found;
  }
  walk(tree.topNode);
  const model = { diagramType: 'dot', itemCount: nodes.size + clusters.size, edgeCount: strict ? strictEdges.size : edges.length, warnings: [] };
  validateModel(model); return model;
}
