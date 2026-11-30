import type { EngineId } from './contracts';

export const ENGINE_VERSIONS: Readonly<Record<EngineId, string>> = Object.freeze({
  mermaid: '12.4.0', dot: '3.31.0', flow: '1.18.0', sequence: '2.0.1',
});
export const DIAGRAM_CONFIG_VERSION = 'fast-file-fixed-default-simple-v1';
export const SVG_POLICY_VERSION = 'fast-file-svg-v1';
export type DiagramRoute =
  | { engine: EngineId; language: string }
  | { engine: null; language: string; reason: string };

/** Only an explicitly marked fence is a diagram. The original source is never rewritten. */
export function resolveDiagram(language: string, source: string): DiagramRoute {
  const word = language.trim().split(/\s+/, 1)[0].toLowerCase();
  const aliases: Record<string, EngineId> = {
    mermaid: 'mermaid', dot: 'dot', graphviz: 'dot', flow: 'flow',
    sequence: 'sequence', 'sequence-diagram': 'sequence',
  };
  if (Object.hasOwn(aliases, word)) return { engine: aliases[word], language: word };
  if (['plantuml', 'puml', 'd2', 'nomnoml'].includes(word)) {
    return { engine: null, language: word, reason: '当前版本未内置此图表引擎；源码保留在本地。' };
  }
  if (word === 'flowchart') {
    const first = firstStatement(source);
    // Recognize a real header, not e.g. `graph = value` or a string mentioning =>.
    if (first !== null && /^(?:flowchart|graph)(?:\s+(?:TB|TD|BT|RL|LR))?\s*(?:;|$)/i.test(first)) {
      return { engine: 'mermaid', language: word };
    }
    if (first !== null && /^\w+\s*=>\s*(?:start|end|operation|condition|inputoutput|subroutine)\s*:/i.test(first)) {
      return { engine: 'flow', language: word };
    }
    return { engine: null, language: word, reason: '无法确定 flowchart 语法；请使用明确的 mermaid 或 flow 标识。' };
  }
  return { engine: null, language: word, reason: word ? '当前版本未支持此图表语言。' : '未标记的代码不自动识别为图表。' };
}

/** Skip leading comment tokens, without searching strings or later statements for a match. */
function firstStatement(source: string): string | null {
  let rest = source.replace(/^\uFEFF/, '');
  for (;;) {
    rest = rest.trimStart();
    if (!rest) return null;
    if (/^(?:%%(?!\{)|\/\/|#)/.test(rest)) {
      const newline = rest.indexOf('\n'); if (newline < 0) return null;
      rest = rest.slice(newline + 1); continue;
    }
    if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/', 2); if (end < 0) return null;
      rest = rest.slice(end + 2); continue;
    }
    // Inline comments are valid after a header, but quotes are never stripped.
    return rest.split(/\r?\n/, 1)[0].replace(/\s+(?:%%|\/\/|#).*$/, '').trim();
  }
}
