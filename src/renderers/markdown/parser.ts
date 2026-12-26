import MarkdownIt, { type MarkdownIt as MarkdownParser, type Token } from 'markdown-it';
import taskLists from 'markdown-it-task-lists';
import type { OutlineItem } from '../../domain/outline';
import { LIMITS } from '../../domain/limits';
import { escapeHTML, passiveHTML } from './safe-html';
import { isImageResourceCandidate } from './services';
import { assertInlineLayout, assertPassiveHTMLLayout } from './layout-budget';
import type { BlockKind, MarkdownBlock, MarkdownHeading, ParsedMarkdown } from './model';
import { markdownMath, type MathExpression } from './math';

function fingerprint(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}
export function decodeMarkdown(bytes: ArrayBuffer): { text: string; lineStarts: number[] } {
  if (bytes.byteLength > LIMITS.textBytes) throw new Error('FILE_TOO_LARGE');
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('UNSUPPORTED_ENCODING'); }
  text = text.replace(/\r\n?/g, '\n');
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') {
    lineStarts.push(i + 1);
    if (lineStarts.length > LIMITS.textLines) throw new Error('TOO_MANY_LINES');
  }
  return { text, lineStarts };
}
const diagramLanguages = new Set(['mermaid', 'dot', 'graphviz', 'flow', 'flowchart', 'sequence', 'sequence-diagram', 'plantuml', 'puml', 'd2', 'nomnoml']);
function kind(token: Token): BlockKind {
  if (token.type === 'heading_open') return 'heading';
  if (token.type === 'fence' || token.type === 'code_block') return 'code';
  if (token.type === 'paragraph_open') return 'paragraph';
  if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') return 'list';
  if (token.type === 'table_open') return 'table';
  if (token.type === 'html_block') return 'html';
  return 'other';
}
function headingText(tokens: Token[]): string {
  return tokens.map(t => t.type === 'image' ? t.content : ['text', 'code_inline', 'html_inline', 'qf_math_inline'].includes(t.type) ? (t.type === 'html_inline' ? '' : t.content) : t.children ? headingText(t.children) : t.type === 'softbreak' || t.type === 'hardbreak' ? ' ' : '').join('');
}
function firstTopLevelBlock(tokens: Token[]): Token | undefined {
  let depth = 0;
  for (const token of tokens) {
    if (depth === 0 && token.map && !token.hidden) return token;
    depth += token.nesting;
  }
  return undefined;
}
export function buildOutline(headings: MarkdownHeading[]): OutlineItem[] {
  type Mutable = Omit<OutlineItem, 'children'> & { children: Mutable[] };
  const roots: Mutable[] = []; const stack: Mutable[] = [];
  for (const h of headings) {
    const item: Mutable = { id: h.id, label: h.label, level: h.level,
      target: { kind: 'markdown', blockId: h.id, sourceLine: h.sourceLine }, children: [] };
    while (stack.length && stack.at(-1)!.level >= h.level) stack.pop();
    (stack.at(-1)?.children ?? roots).push(item); stack.push(item);
  }
  return roots;
}

/** Pair == like emphasis. Let markdown-it protect escaped text, link URLs,
 * inline code and math, and balance nested styles before creating <mark>. */
function markdownHighlight(md: MarkdownParser) {
  md.inline.ruler.before('emphasis', 'qf_highlight', (state, silent) => {
    const start = state.pos;
    if (silent || state.src[start] !== '=' || state.src[start + 1] !== '=' ||
        state.src[start - 1] === '=' || state.src[start + 2] === '=') return false;
    const token = state.push('text', '', 0);
    token.content = '==';
    state.delimiters.push({ marker: 61, token: state.tokens.length - 1, end: -1,
      open: /\S/.test(state.src[start + 2] ?? ''), close: /\S/.test(state.src[start - 1] ?? '') });
    state.pos += 2;
    return true;
  });
  md.inline.ruler2.before('emphasis', 'qf_highlight', state => {
    const pair = (markers: typeof state.delimiters) => {
      for (const m of markers) {
        if (m.marker !== 61 || m.end < 0) continue;
        const open = state.tokens[m.token], close = state.tokens[markers[m.end].token];
        open.type = 'mark_open'; close.type = 'mark_close';
        open.tag = close.tag = 'mark'; open.nesting = 1; close.nesting = -1;
        open.content = close.content = '';
      }
    };
    pair(state.delimiters);
    for (const meta of state.tokens_meta) if (meta?.delimiters) pair(meta.delimiters);
  });
}

export function parseMarkdownBytes(bytes: ArrayBuffer): ParsedMarkdown {
  const decoded = decodeMarkdown(bytes);
  // CommonMark preset with only the required GFM extensions enabled.
  const md = new MarkdownIt('commonmark', { html: true, linkify: false, typographer: false }).enable(['table', 'strikethrough']);
  const defaultValidateLink = md.validateLink.bind(md);
  // markdown-it's default data MIME list omits SVG and several passive image
  // formats. Admit our data:image candidates into tokenization only; transform
  // removes every URL before rendering and the injected resource service must
  // validate/decode/sanitize it before returning a Blob. Keep all other protocol
  // checks (including javascript/vbscript) intact.
  md.validateLink = url => /^data:/i.test(url) ? isImageResourceCandidate(url) : defaultValidateLink(url);
  md.use(taskLists, { enabled: false, label: false });
  md.use(markdownHighlight);
  const math: MathExpression[] = [];
  md.use(markdownMath, math);
  const tokens = md.parse(decoded.text, {});
  const result: ParsedMarkdown = { ...decoded, chunks: [], blocks: [], headings: [], outline: [], resources: [], diagrams: [], math };
  const seen = new Map<string, number>(); const slugs = new Set<string>(); const nextSlug = new Map<string, number>();
  const id = (type: string, content: string): string => {
    const base = `qf-md-${type}-${fingerprint(content.trim().replace(/\s+/g, ' '))}`;
    const n = seen.get(base) ?? 0; seen.set(base, n + 1); return `${base}-${n}`;
  };
  const reference = (kind: 'image' | 'link', destination: string, label: string): string => {
    const id = `r${result.resources.length}`; result.resources.push({ id, kind, destination, label }); return id;
  };
  const nodeIds = new Map<Token, string>();
  const diagramTokens = new Set<Token>();
  const diagramLanguagesById = new Map<string, string>();
  const firstBlock = firstTopLevelBlock(tokens);
  const documentTitle = firstBlock?.type === 'heading_open' && firstBlock.tag === 'h1' ? firstBlock : undefined;
  const sourceContent = (t: Token): string => decoded.text.slice(decoded.lineStarts[t.map![0]], decoded.lineStarts[t.map![1]] ?? decoded.text.length);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.type === 'heading_open' && t.map) {
      const label = headingText(tokens[i + 1]?.children ?? []);
      const base = label.toLowerCase().trim().replace(/[^\p{L}\p{N}_\s-]/gu, '').replace(/\s+/g, '-') || 'section';
      let slug = base; let n = nextSlug.get(base) ?? 1;
      while (slugs.has(slug)) slug = `${base}-${n++}`;
      nextSlug.set(base, n); slugs.add(slug);
      const headingId = id('heading', sourceContent(t)); nodeIds.set(t, headingId);
      if (t === documentTitle) t.attrSet('class', 'qf-md-document-title');
      result.headings.push({ id: headingId, slug, label, level: Number(t.tag.slice(1)), sourceLine: t.map[0] });
    }
    if (t.type === 'fence' && t.map) {
      const language = (t.info.trim().split(/\s+/)[0] ?? '').toLowerCase();
      if (diagramLanguages.has(language)) {
        const diagramId = id('diagram', sourceContent(t)); nodeIds.set(t, diagramId); diagramTokens.add(t);
        diagramLanguagesById.set(diagramId, language);
        result.diagrams.push({ id: diagramId, language, source: t.content, sourceLine: t.map[0], endLineExclusive: t.map[1] });
      }
    }
  }
  // Convert all destinations to opaque IDs before rendering. Raw HTML gets its own
  // structured passive serializer; no resource-bearing user string enters a DOM.
  const transform = (list: Token[]): void => {
    for (const t of list) {
      // markdown-it emits alignment as inline style, which the DOM boundary
      // removes. Only translate its three table delimiter values, never raw HTML.
      if (t.type === 'th_open' || t.type === 'td_open') {
        const style = t.attrGet('style');
        const align = typeof style === 'string' && /^text-align:(left|center|right)$/.exec(style);
        if (align) t.attrs![t.attrIndex('style')] = ['class', `qf-md-align-${align[1]}`];
      }
      if (t.type === 'image' || t.type === 'link_open') {
        const key = t.type === 'image' ? 'src' : 'href';
        const destination = t.attrGet(key);
        t.attrs = (t.attrs ?? []).filter(([name]) => name !== key);
        if (destination !== null) t.attrSet('data-qf-resource', reference(t.type === 'image' ? 'image' : 'link', String(destination), t.content));
      }
      if (t.type === 'html_block' || t.type === 'html_inline') {
        // Task plugin produces this exact passive disabled control, never user attrs.
        if (t.type === 'html_inline' && /^<input class="task-list-item-checkbox"(?: checked="")? disabled="" type="checkbox">$/.test(t.content)) {
          t.content = t.content.includes('checked=') ? '<input type="checkbox" disabled checked>' : '<input type="checkbox" disabled>';
        } else { t.content = passiveHTML(t.content, md.utils.unescapeAll, reference); assertPassiveHTMLLayout(t.content, md.utils.unescapeAll); }
      }
      if (t.children) transform(t.children);
    }
  };
  transform(tokens);
  for (const token of tokens) if (token.type === 'inline') {
    // Destinations/data images and formatting source do not contribute shaped
    // glyphs. Count the visible inline token stream, including inline code.
    const visible = (token.children ?? []).map(child => ['text', 'code_inline', 'image', 'qf_math_inline'].includes(child.type) ? child.content
      : ['softbreak', 'hardbreak'].includes(child.type) ? '\n' : '').join('');
    assertInlineLayout(visible);
  }
  const fence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (ts, index, options, env, renderer) => {
    const t = ts[index]!; const nodeId = nodeIds.get(t);
    if (diagramTokens.has(t)) {
      return `<div data-qf-node="${nodeId}" data-qf-diagram="${nodeId}" class="qf-md-diagram"><p></p><pre><code>${escapeHTML(t.content)}</code></pre></div>\n`;
    }
    const html = fence(ts, index, options, env, renderer);
    return nodeId ? html.replace('<pre', `<pre data-qf-node="${nodeId}"`) : html;
  };
  const code = md.renderer.rules.code_block!;
  md.renderer.rules.code_block = (ts, index, options, env, renderer) => code(ts, index, options, env, renderer).replace('<pre', `<pre data-qf-node="${nodeIds.get(ts[index]!)}"`);
  const makeBlock = (blockId: string, type: BlockKind, start: number, end: number, startNode: string, endNode: string, startEdge: 'top' | 'bottom' = 'top', endEdge: 'top' | 'bottom' = 'bottom'): MarkdownBlock =>
    ({ id: blockId, kind: type, source: { startLine: start, endLineExclusive: end }, start: { nodeId: startNode, edge: startEdge }, end: { nodeId: endNode, edge: endEdge } });
  let nodeEstimate = 0;
  for (let i = 0; i < tokens.length;) {
    const t = tokens[i]!;
    let end = i + 1;
    if (t.nesting === 1) { let depth = 1; while (end < tokens.length && depth) depth += tokens[end++]!.nesting; }
    const group = tokens.slice(i, end);
    if (t.map && !t.hidden) {
      const nodeId = nodeIds.get(t) ?? id(kind(t), sourceContent(t)); nodeIds.set(t, nodeId);
      if (t.nesting === 1) t.attrSet('data-qf-node', nodeId);
      const nested = group.filter(g => g !== t && diagramTokens.has(g));
      let startLine = t.map[0]; let startNode = nodeId; let startEdge: 'top' | 'bottom' = 'top';
      for (const d of nested) {
        const diagramId = nodeIds.get(d)!;
        if (d.map![0] > startLine) result.blocks.push(makeBlock(`${nodeId}-part-${startLine - t.map[0]}`, kind(t), startLine, d.map![0], startNode, diagramId, startEdge, 'top'));
        result.blocks.push(makeBlock(diagramId, 'diagram', d.map![0], d.map![1], diagramId, diagramId));
        startLine = d.map![1]; startNode = diagramId; startEdge = 'bottom';
      }
      if (startLine < t.map[1]) result.blocks.push(makeBlock(nested.length ? `${nodeId}-part-${startLine - t.map[0]}` : nodeId,
        diagramTokens.has(t) ? 'diagram' : kind(t), startLine, t.map[1], startNode, nodeId, startEdge));
      for (const child of group) if (child.type === 'heading_open' && nodeIds.has(child)) child.attrSet('data-qf-node', nodeIds.get(child)!);
      let html = md.renderer.render(group, md.options, {});
      if (t.type === 'html_block') html = `<div data-qf-node="${nodeId}">${html}</div>`;
      if (t.type === 'hr') html = html.replace('<hr', `<hr data-qf-node="${nodeId}"`);
      if (t.type === 'qf_math_block') html = html.replace('<div', `<div data-qf-node="${nodeId}"`);
      nodeEstimate += (html.match(/<[^>]*>|[^<]+/g) ?? []).filter(part => !part.startsWith('</')).length;
      if (nodeEstimate > LIMITS.renderedNodes) throw new Error('TOO_MANY_NODES');
      result.chunks.push(html);
    }
    i = end;
  }
  for (const expression of math) {
    nodeEstimate += (expression.html.match(/<[^>]*>|[^<]+/g) ?? []).filter(part => !part.startsWith('</')).length;
    if (nodeEstimate > LIMITS.renderedNodes) throw new Error('TOO_MANY_NODES');
  }
  result.outline = buildOutline(result.headings);
  // A styled opening H1 alone is not proof: it may be the first of several
  // peers, or the only navigation target. Keep the full tree for Quick Look.
  const root = result.outline[0];
  if (documentTitle && result.outline.length === 1 && root?.label.trim() && root.children.length) {
    result.outline[0] = { ...root, documentTitle: true };
  }
  return result;
}
