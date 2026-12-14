import {it,expect} from 'vitest';
import {assertPassiveMermaid, prepareMermaidSource} from '../../src/renderers/diagrams/mermaid-policy';
it('accepts scalar titles and rejects document-controlled engine configuration',()=>{
  expect(prepareMermaidSource('---\ntitle: Reader\n---\nflowchart LR\n A-->B')).toContain('title: "Reader"');
  for(const source of ['---\nconfig:\n securityLevel: loose\n---\nflowchart LR','---\ntitle: one\ntitle: two\n---\nflowchart LR','---\ntitle: "<script>"\n---\nflowchart LR']) expect(()=>prepareMermaidSource(source)).toThrow('DIAGRAM_CONFIG_REJECTED');
});
it('allows Mermaid reverse edges and passive br breaks in flowcharts while rejecting authored HTML and active grammar', () => {
  for (const edge of ['<-->', '<==>', '<-.->', '<--', '<|--', '<|..']) expect(() => assertPassiveMermaid(`flowchart TB\n A ${edge} B`)).not.toThrow();
  for (const br of ['<br>', '<br/>', '<br />']) {
    for (const source of [
      `flowchart TD\nA[Salary Certificate${br}工资证明]\nA --> B[信用卡申请]`,
      `graph LR\nA["x${br}y"] -->|line1${br}line2| B`,
      `flowchart TB; A[x${br}y]`,
      `%% leading comment\nflowchart TD\nsubgraph S["Title${br}Sub"]\nA-->B\nend`,
    ]) {
      expect(() => assertPassiveMermaid(source), source).not.toThrow();
      expect(prepareMermaidSource(source)).toBe(source);
    }
  }
  for (const source of ['A["<script>alert(1)</script>"]', 'A["<img src=x>"]', 'A["x<br onload=1/>y"]', 'A["x<br id=x/>y"]', 'A["x<br  />y"]', 'A["x<BR/>y"]', 'A["x</br>y"]', 'A["<scr<br/>ipt>"]', 'A["x<br/>y"]; click A "https://example.com"', 'A["x<br/>y"]\n%%{init:{}}%%', 'A@{img:"file", label:"x<br/>y"}', 'A["![img](https://evil.invalid)<br/>y"]']) {
    expect(() => assertPassiveMermaid(`flowchart TB\n${source}`), source).toThrow('DIAGRAM_ACTIVE_CONTENT');
  }
  expect(() => assertPassiveMermaid('flowchart TB<br/>\nA-->B')).toThrow('DIAGRAM_ACTIVE_CONTENT');
});
