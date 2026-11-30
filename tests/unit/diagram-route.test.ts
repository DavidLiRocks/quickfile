import { it,expect } from 'vitest';
import { routeDiagram } from '../../src/renderers/diagrams/route';
it('routes explicit fence aliases without guessing unmarked or ambiguous input',()=>{
  expect(routeDiagram('GraphViz extra','digraph{}')).toBe('dot');
  expect(routeDiagram('SEQUENCE-DIAGRAM','A->B: Hi')).toBe('sequence');
  expect(routeDiagram('flowchart','%% comment\nflowchart LR\n A-->B')).toBe('mermaid');
  expect(routeDiagram('flowchart','// comment\ns=>start: Begin')).toBe('flow');
  expect(routeDiagram('flowchart','"label with =>operation: inside"')).toBe(null);
  for(const language of ['','text','plantuml','puml','d2','nomnoml']) expect(routeDiagram(language,'flowchart LR\n A-->B')).toBe(null);
});
