import { describe, expect, it } from 'vitest';
import { resolveDiagram } from '../../src/renderers/diagrams/registry';
import en from '../../src/i18n/messages/en.json';

describe('explicit diagram routing', () => {
  it.each([
    [' MeRmAiD linenums', 'sequenceDiagram', 'mermaid'], ['DOT {#x}', 'graph{}', 'dot'],
    ['graphviz extra', 'digraph{}', 'dot'], ['FLOW', 'a=>start: Start', 'flow'],
    ['Sequence', 'A->B: Hi', 'sequence'], ['sequence-diagram simple', 'A->B: Hi', 'sequence'],
    ['flowchart', '\uFEFF\n%% comment\nflowchart LR\n A-->B', 'mermaid'],
    ['flowchart', '\n/* comment\n ignored */ // another\n# comment\ngraph TB; A-->B', 'mermaid'],
    ['flowchart', 'graph LR %% heading\n A-->B', 'mermaid'],
    ['flowchart', '%%{init: {}}%%\nflowchart LR', 'mermaid'],
    ['flowchart', '---\ntitle: Demo\n---\nflowchart LR', 'mermaid'],
    ['flowchart', '\n// comment\n st => start: Open\nst->e', 'flow'],
  ])('%s routes its actual first statement', (language, source, engine) => {
    expect(resolveDiagram(language, source).engine).toBe(engine);
  });
  it.each([
    ['', 'flowchart LR\n A-->B'], ['javascript', 'flowchart LR\n A-->B'],
    ['typescript mermaid', 'flowchart LR'], ['flowchart', 'const text = "a=>start: label"'],
    ['flowchart', '"a=>start: label"'], ['flowchart', 'graph = value'], ['flowchart', 'graph object'],
    ['flowchart', 'a->b\nst=>start: Open'], ['flowchart', '%% only comment'],
    ['flowchart', '/* unfinished graph LR'], ['flowchart', '%%{init: {}'],
    ['flowchart', 'a=>unknown: Label'], ['flowchart', ''],
  ])('%s does not guess ambiguous or ordinary code', (language, source) => {
    expect(resolveDiagram(language, source).engine).toBeNull();
  });
  it.each(['plantuml', 'puml', 'd2', 'nomnoml'])('%s stays local source', language => {
    const route = resolveDiagram(language.toUpperCase(), 'flowchart LR\n A-->B');
    expect(route.engine).toBeNull();
    if (!route.engine) { expect(route.reasonKey).toBe('diagram.engineUnavailable'); expect(route.reason).toBe(en['diagram.engineUnavailable']); }
  });
});
