import {it,expect} from 'vitest';
import {prepareMermaidSource} from '../../src/renderers/diagrams/mermaid-policy';
it('accepts scalar titles and rejects document-controlled engine configuration',()=>{
  expect(prepareMermaidSource('---\ntitle: Reader\n---\nflowchart LR\n A-->B')).toContain('title: "Reader"');
  for(const source of ['---\nconfig:\n securityLevel: loose\n---\nflowchart LR','---\ntitle: one\ntitle: two\n---\nflowchart LR','---\ntitle: "<script>"\n---\nflowchart LR']) expect(()=>prepareMermaidSource(source)).toThrow('DIAGRAM_CONFIG_REJECTED');
});
