import {it,expect} from 'vitest';
import {assertPassiveMermaid, prepareMermaidSource} from '../../src/renderers/diagrams/mermaid-policy';
it('accepts scalar titles and rejects document-controlled engine configuration',()=>{
  expect(prepareMermaidSource('---\ntitle: Reader\n---\nflowchart LR\n A-->B')).toContain('title: "Reader"');
  for(const source of ['---\nconfig:\n securityLevel: loose\n---\nflowchart LR','---\ntitle: one\ntitle: two\n---\nflowchart LR','---\ntitle: "<script>"\n---\nflowchart LR']) expect(()=>prepareMermaidSource(source)).toThrow('DIAGRAM_CONFIG_REJECTED');
});
it('allows Mermaid reverse edges while still rejecting authored HTML and active grammar', () => {
  for (const edge of ['<-->', '<==>', '<-.->', '<--', '<|--', '<|..']) expect(() => assertPassiveMermaid(`flowchart TB\n A ${edge} B`)).not.toThrow();
  for (const source of ['A["<script>alert(1)</script>"]', 'A["<img src=x>"]', 'A["<br/>"]', 'click A "https://example.com"', '%%{init:{}}%%', 'A@{img:"file"}']) {
    expect(() => assertPassiveMermaid(`flowchart TB\n${source}`)).toThrow('DIAGRAM_ACTIVE_CONTENT');
  }
});
