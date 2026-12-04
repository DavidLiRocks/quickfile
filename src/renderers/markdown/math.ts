import type { MarkdownIt, StateBlock } from 'markdown-it';
import katex from 'katex';
import { escapeHTML } from './safe-html';
import { LIMITS } from '../../domain/limits';
import { assertLayoutUnits } from './layout-budget';

export interface MathExpression { id: string; source: string; html: string; display: boolean }

/** Parse before Markdown escaping/emphasis so TeX subscripts and backslashes
 * survive. Fences and inline code retain their ordinary Markdown precedence. */
export function markdownMath(md: MarkdownIt, expressions: MathExpression[]): void {
  let renderedNodes = 0;
  md.inline.ruler.before('escape', 'qf_math', (state, silent) => {
    const start = state.pos, source = state.src;
    const bracket = source.startsWith('\\(', start);
    const dollar = source[start] === '$' && source[start + 1] !== '$' && source[start - 1] !== '$';
    if (!bracket && !dollar) return false;
    const open = bracket ? '\\(' : '$', close = bracket ? '\\)' : '$';
    const from = start + open.length;
    if (dollar && /\s/.test(source[from] ?? ' ')) return false;
    let end = from;
    for (;;) {
      end = source.indexOf(close, end);
      if (end < 0 || source.slice(from, end).includes('\n')) return false;
      let escapes = 0;
      for (let i = end - 1; i >= from && source[i] === '\\'; i--) escapes++;
      if (escapes % 2 || (dollar && (source[end + 1] === '$' || /\s/.test(source[end - 1] ?? ' ') || /\d/.test(source[end + 1] ?? '')))) { end += close.length; continue; }
      break;
    }
    if (end === from) return false;
    if (!silent) { const token = state.push('qf_math_inline', '', 0); token.content = source.slice(from, end); }
    state.pos = end + close.length; return true;
  });
  const line = (state: StateBlock, index: number) => state.src.slice(state.bMarks[index]! + state.tShift[index]!, state.eMarks[index]);
  md.block.ruler.before('fence', 'qf_math', (state, start, end, silent) => {
    if (state.sCount[start]! - state.blkIndent >= 4) return false;
    const first = line(state, start), open = first.startsWith('$$') ? '$$' : first.startsWith('\\[') ? '\\[' : undefined;
    if (!open) return false;
    const close = open === '$$' ? '$$' : '\\]';
    const parts = [first.slice(open.length)];
    let next = start, closed = false;
    for (; next < end; next++) {
      if (next !== start) {
        if (state.sCount[next]! < state.blkIndent && line(state, next).trim()) break;
        parts.push(line(state, next));
      }
      const last = parts.at(-1)!, offset = last.indexOf(close);
      if (offset >= 0 && !last.slice(offset + close.length).trim()) { parts[parts.length - 1] = last.slice(0, offset); closed = true; break; }
    }
    // An unmatched delimiter stays readable prose instead of swallowing EOF.
    if (!closed) return false;
    if (silent) return true;
    const token = state.push('qf_math_block', 'div', 0);
    token.block = true; token.map = [start, next + 1]; token.content = parts.join('\n').trim();
    state.line = next + 1; return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  const render = (source: string, display: boolean) => {
    const id = `m${expressions.length}`;
    assertLayoutUnits(source.length, 8192);
    let html: string;
    try {
      // These options are app-owned. TeX never gets HTML, link, image or macro
      // authority, and every expression has independent expansion/size limits.
      html = katex.renderToString(source, { displayMode: display, output: 'htmlAndMathml', trust: false,
        strict: 'ignore', throwOnError: false, maxExpand: 1000, maxSize: 20 });
      if (html.length > 256 * 1024) throw new Error('MATH_LIMIT');
    } catch { html = `<span class="qf-md-math-error">${escapeHTML(source)}</span>`; }
    // Enforce this while rendering, before an adversarial document can retain
    // thousands of expanded expressions. The parser also charges ordinary HTML.
    renderedNodes += (html.match(/<[^>]*>|[^<]+/g) ?? []).filter(part => !part.startsWith('</')).length;
    if (renderedNodes > LIMITS.renderedNodes) throw new Error('TOO_MANY_NODES');
    expressions.push({ id, source, html, display });
    const tag = display ? 'div' : 'span';
    return `<${tag} class="qf-md-math${display ? ' qf-md-math-display' : ''}" data-qf-math="${id}"></${tag}>${display ? '\n' : ''}`;
  };
  md.renderer.rules.qf_math_inline = (tokens, index) => render(tokens[index]!.content, false);
  md.renderer.rules.qf_math_block = (tokens, index) => render(tokens[index]!.content, true);
}
