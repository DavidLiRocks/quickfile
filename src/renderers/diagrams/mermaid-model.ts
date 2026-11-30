import type { DiagramModel } from './contracts';

// This is the only adapter that knows the locked Mermaid 12.4.0 DB contracts.
// A missing method fails closed; SVG inspection is never used for model limits.
type DB = Record<string, (...args: any[]) => any>;
function size(value: unknown): number {
  if (value instanceof Map || value instanceof Set) return value.size;
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === 'object') return Object.keys(value).length;
  throw new Error('MODEL_CONTRACT_CHANGED');
}
export function countMermaid(type: string, db: DB): DiagramModel {
  let itemCount: number, edgeCount = 0;
  switch (type) {
    case 'flowchart': case 'flowchart-v2':
      itemCount = size(db.getVertices()) + size(db.getSubGraphs()); edgeCount = size(db.getEdges()); break;
    case 'sequence':
      itemCount = size(db.getActors()) + db.getMessages().filter((m: any) => m.type === 2).length;
      edgeCount = size(db.getMessages()); break;
    case 'class': case 'classDiagram':
      itemCount = size(db.getClasses()) + size(db.getNotes()) + size(db.getNamespaces()); edgeCount = size(db.getRelations()); break;
    case 'state': case 'stateDiagram': case 'stateDiagram-v2':
      // getStates/getRelations describe the root document only. getData is the
      // parser-produced recursive graph, populated by extract before any layout.
      {
        const states=new Set<string>();let relations=0;
        const visit=(node:any)=>{
          if(node.stmt==='state' || node.stmt==='default') states.add(node.id);
          if(node.stmt==='relation') {relations++;visit(node.state1);visit(node.state2);}
          for(const child of node.doc ?? []) visit(child);
        };
        visit(db.getRootDocV2());
        const graph=db.getData();
        itemCount=Math.max(states.size,size(graph.nodes));edgeCount=Math.max(relations,size(graph.edges));break;
      }
    case 'er': itemCount = size(db.getEntities()); edgeCount = size(db.getRelationships()); break;
    case 'gantt': case 'journey':
      itemCount = size(db.getTasks()) + size(db.getSections()); break;
    case 'timeline': {
      const tasks = db.getTasks();
      itemCount = tasks.length + size(db.getSections());
      edgeCount = tasks.reduce((n: number, t: any) => n + (t.events?.length ?? 0), 0); break;
    }
    case 'pie': itemCount = size(db.getSections()); break;
    case 'gitGraph': {
      const commits = db.getCommitsArray();
      itemCount = commits.length + size(db.getBranches());
      edgeCount = commits.reduce((n: number, c: any) => n + (c.parents?.length ?? 0), 0); break;
    }
    case 'mindmap': {
      const tree = db.getMindmap();
      const visit = (node: any): number => node ? 1 + (node.children ?? []).reduce((n: number, c: any) => n + visit(c), 0) : 0;
      itemCount = visit(tree); edgeCount = Math.max(0, itemCount - 1); break;
    }
    case 'c4':
      itemCount = size(db.getC4ShapeArray()) + db.getBoundaries().filter((b: any) => b.alias !== 'global').length;
      edgeCount = size(db.getRels()); break;
    case 'architecture':
      itemCount = size(db.getServices()) + size(db.getGroups()) + size(db.getJunctions()); edgeCount = size(db.getEdges()); break;
    default: throw new Error(`DIAGRAM_UNSUPPORTED:${type}`);
  }
  return { diagramType: type, itemCount, edgeCount, warnings: [] };
}

export function normalizeArchitectureIcons(db: DB): string[] {
  const builtins = new Set(['cloud', 'database', 'disk', 'internet', 'server']);
  const warnings: string[] = [];
  for (const node of [...db.getServices(), ...db.getGroups()]) {
    if (node.icon && !builtins.has(node.icon)) {
      warnings.push(`External icon ${node.icon} replaced with server`);
      node.icon = 'server';
    }
  }
  return warnings;
}
