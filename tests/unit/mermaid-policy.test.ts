import { describe, expect, it } from 'vitest';
import { assertPassiveMermaid, prepareMermaidRender, prepareMermaidSource } from '../../src/renderers/diagrams/mermaid-policy';

describe('Mermaid config whitelist and frontmatter/init directives', () => {
  it('keeps frontmatter first without shifting body lines or exposing unvalidated config', () => {
    const prepared = prepareMermaidRender('\n---\ntitle: Demo\n---\nflowchart LR\nA-->B');
    expect(prepared.source.startsWith('---\n')).toBe(true);
    expect(prepared.parserLines).toEqual([5, 6]);
    for (const gap of ['', '\n']) {
      expect(() => prepareMermaidRender(`%%{init: {}}%%${gap}---\nconfig:\n  fontFamily: monospace\n---\nflowchart LR\nA-->B`))
        .toThrow('DIAGRAM_CONFIG_REJECTED');
    }
  });

  it('reports the correct section when directive keys share a name', () => {
    const source = '%%{init: {\n  "flowchart": {"rankSpacing": 50},\n  "state": {"rankSpacing": 999}\n}}%%\nstateDiagram-v2\nA-->B';
    expect(() => prepareMermaidRender(source)).toThrow('DIAGRAM_CONFIG_REJECTED: line 3: "state.rankSpacing"');
  });

  it('accepts scalar titles and whitelisted display config while rejecting dangerous or unknown settings', () => {
    expect(prepareMermaidSource('---\ntitle: Reader\n---\nflowchart LR\n A-->B')).toContain('title: "Reader"');

    const yamlConfig = prepareMermaidRender(
      '---\ntitle: Arch\nconfig:\n  look: classic\n  flowchart:\n    rankSpacing: 26\n    nodeSpacing: 40\n    curve: basis\n    useMaxWidth: true\n---\nflowchart LR\nA-->B',
    );
    expect(yamlConfig.config).toEqual({
      look: 'classic',
      flowchart: { rankSpacing: 26, nodeSpacing: 40, curve: 'basis', useMaxWidth: true },
    });
    expect(yamlConfig.source).toContain('title: "Arch"');
    expect(yamlConfig.source).not.toContain('rankSpacing');
    expect(yamlConfig.source.split('\n').length).toBe(12);

    const initConfig = prepareMermaidRender(
      '%%{init: {"flowchart": {"rankSpacing": 30, "curve": "linear"}, "sequence": {"mirrorActors": false}}}%%\nflowchart LR\nA-->B',
    );
    expect(initConfig.config).toEqual({
      flowchart: { rankSpacing: 30, curve: 'linear' },
      sequence: { mirrorActors: false },
    });
    expect(initConfig.source).not.toContain('%%{init');
    expect(initConfig.source.split('\n').length).toBe(3);

    for (const source of [
      '---\nconfig:\n  securityLevel: loose\n---\nflowchart LR',
      '---\nconfig:\n  flowchart:\n    htmlLabels: true\n---\nflowchart LR',
      '---\nconfig:\n  flowchart:\n    defaultRenderer: elk\n---\nflowchart LR',
      '---\nconfig:\n  flowchart:\n    rankSpacing: 9999\n---\nflowchart LR',
      '---\ntitle: one\ntitle: two\n---\nflowchart LR',
      '---\ntitle: "<script>"\n---\nflowchart LR',
      '%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\nA-->B',
      '%%{init: {"layout": "elk"}}%%\nflowchart LR\nA-->B',
      '%%{init: {"themeCSS": "body { display: none }"}}%%\nflowchart LR\nA-->B',
      '%%{init: {"__proto__": {"polluted": true}}}%%\nflowchart LR\nA-->B',
      '%%{init: {"look": "handDrawn"}}%%\nflowchart LR\nA-->B',
      '%%{wrap}%%\nflowchart LR\nA-->B',
      '%%{init: {broken}%%\nflowchart LR\nA-->B',
    ]) {
      expect(() => prepareMermaidSource(source), source).toThrow(/DIAGRAM_CONFIG_REJECTED/);
    }

    expect(() => prepareMermaidRender('---\nconfig:\n  flowchart:\n    rankSpacing: 9999\n---\nflowchart LR')).toThrow(/DIAGRAM_CONFIG_REJECTED: line 4:/);
    expect(() => assertPassiveMermaid('---\nconfig:\n  securityLevel: loose\n---\nflowchart LR')).toThrow(/DIAGRAM_CONFIG_REJECTED: line 3:/);
    expect(() => prepareMermaidRender('%%{init: {\n  "flowchart": {\n    "rankSpacing": 9999\n  }\n}}%%\nflowchart LR')).toThrow(/DIAGRAM_CONFIG_REJECTED: line 3:/);
  });
});

describe('Mermaid passive text, br normalization, and active-content boundaries', () => {
  it('allows reverse edges, math comparisons, prose "click"/"icon:", and br breaks across supported diagram types', () => {
    for (const edge of ['<-->', '<==>', '<-.->', '<--', '<|--', '<|..']) {
      expect(() => assertPassiveMermaid(`flowchart TB\n A ${edge} B`)).not.toThrow();
    }

    for (const br of ['<br>', '<br/>', '<br />', '<br  />', '<BR/>']) {
      for (const source of [
        `flowchart TD\nA[Salary Certificate${br}工资证明]\nA --> B[信用卡申请]`,
        `graph LR\nA["x${br}y"] -->|line1${br}line2| B`,
        `flowchart TB; A[x${br}y]`,
        `%% leading comment\nflowchart TD\nsubgraph S["Title${br}Sub"]\nA-->B\nend`,
        `stateDiagram-v2\n[*] --> Idle\nIdle: Wait${br}Ready`,
        `erDiagram\nUSER ||--o{ ORDER : "has${br}many"`,
        `mindmap\n root((App${br}Core))`,
      ]) {
        expect(() => assertPassiveMermaid(source), source).not.toThrow();
        const canonical = br === '<br>' || br === '<br/>' || br === '<br />' ? br : '<br/>';
        expect(prepareMermaidSource(source)).toContain(canonical);
      }

      const timelineOut = prepareMermaidSource(`timeline\n 2024 : Launch${br}GA`);
      expect(timelineOut).toContain('Launch<br>GA');

      for (const noBrSource of [
        `classDiagram\nclass Reader\nReader : open()${br}close()`,
        `gantt\ntitle Plan\nsection S\nTask${br}One :a1, 2026-01-01, 1d`,
        `pie title Formats\n"One${br}Two" : 60\n"Other" : 40`,
        `gitGraph\ncommit id: "One${br}Two"`,
      ]) {
        const out = prepareMermaidSource(noBrSource);
        expect(out).not.toMatch(/<br/i);
      }
    }

    for (const prose of [
      'flowchart TD\nA[延迟 < 200ms] --> B[a < b and x<10]',
      'flowchart TD\nA[a<b] --> B[p99<max]',
      'flowchart TD\nA["a<b and c > d"] --> B["p99<max && avg >min"]',
      'flowchart TD\nA["Save; click here"] --> B[Please click here]',
      'flowchart TD\nA@{ shape: rect, label: "icon: none" } --> B[icon: none]',
      'classDiagram\nclass A\n<<interface>> A',
      'sequenceDiagram\nA->>B: count < 10 and click ok',
    ]) {
      expect(() => assertPassiveMermaid(prose), prose).not.toThrow();
    }
    expect(prepareMermaidSource('flowchart TD\nA[a<b] --> B[p99<max]')).toContain('A[a#lt;b] --> B[p99#lt;max]');
    expect(prepareMermaidSource('pie title Sales<br/>Report\n"A" : 100')).toContain('pie title Sales Report');
    expect(() => assertPassiveMermaid('flowchart LR\nA@{ label: "Cost {USD}, icon: none", shape: rect }')).not.toThrow();
    expect(prepareMermaidSource('classDiagram\nclass A\n<<interface>> A')).toContain('<<interface>>');
    expect(prepareMermaidRender('---\ntitle: Demo\n---\n%%{init: {"flowchart": {"rankSpacing": 20}}}%%\nflowchart LR\nA-->B').parserLines).toEqual([5, 6]);
  });

  it('rejects HTML tags, active callbacks, and external img/icon attributes with line info', () => {
    for (const bad of [
      'A["<script>alert(1)</script>"]',
      'A["<b>bold</b>"]',
      'A["<img src=x>"]',
      'A["x<br onload=1/>y"]',
      'A["x<br id=x/>y"]',
      'A["x</br>y"]',
      'A["<scr<br/>ipt>"]',
      'A["x<br/>y"]; click A "https://example.com"',
      'click A "https://example.com"',
      'A@{img:"file", label:"x<br/>y"}',
      'A@{icon:"mdi:home", label:"Home"}',
      'A@{ label: "Cost {USD}", icon: "example" }',
      'A@{ "icon": "example" }',
      "A@{ 'img': 'example' }",
      'A["x<script and y>z"]',
      'A["x<br and y>z"]',
      'A["![img](https://evil.invalid)<br/>y"]',
      'A[icon(home)]',
    ]) {
      expect(() => assertPassiveMermaid(`flowchart TB\n${bad}`), bad).toThrow(/DIAGRAM_ACTIVE_CONTENT: line \d+:/);
    }

    expect(() => assertPassiveMermaid('flowchart TB<br/>\nA-->B')).toThrow(/DIAGRAM_ACTIVE_CONTENT/);
  });
});
