import { defineLanguageFacet, DocInput, ensureSyntaxTree, Language, language, languageDataProp } from '@codemirror/language';
import { EditorSelection, StateEffect, StateField, type EditorState, type SelectionRange, type TransactionSpec } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';
import { parser, Strikethrough, Table, TaskList } from '@lezer/markdown';

const facet = defineLanguageFacet();
const highlight = { resolve: 'Highlight', mark: 'HighlightMark' };
const sup = { resolve: 'Sup', mark: 'ScriptMark' }, sub = { resolve: 'Sub', mark: 'ScriptMark' };
const grammar = parser.configure([Strikethrough, Table, TaskList, {
  props: [languageDataProp.add({ Document: facet })],
  defineNodes: ['Highlight', 'HighlightMark', 'Sup', 'Sub', 'ScriptMark'],
  parseInline: [{
    name: 'QuickFileStyles', before: 'HTMLTag',
    parse(cx, ch, pos) {
      if (ch === 61 && cx.char(pos + 1) === 61 && cx.char(pos - 1) !== 61 && cx.char(pos + 2) !== 61) {
        const before = cx.slice(pos - 1, pos), after = cx.slice(pos + 2, pos + 3);
        return cx.addDelimiter(highlight, pos, pos + 2, /\S/.test(after), /\S/.test(before));
      }
      if (ch !== 60) return -1;
      const tag = /^<(\/?)(sup|sub)>/i.exec(cx.slice(pos, pos + 6));
      if (!tag) return -1;
      return cx.addDelimiter(tag[2].toLowerCase() === 'sup' ? sup : sub, pos, pos + tag[0].length, !tag[1], !!tag[1]);
    },
  }],
}]);
const styles = {
  bold: ['StrongEmphasis', '**', '**'], italic: ['Emphasis', '*', '*'],
  strike: ['Strikethrough', '~~', '~~'], highlight: ['Highlight', '==', '=='],
  'inline-code': ['InlineCode', '`', '`'], sup: ['Sup', '<sup>', '</sup>'], sub: ['Sub', '<sub>', '</sub>'],
} as const;
export type Style = keyof typeof styles;
// Empty pairs aren't valid emphasis yet (and "~~~~" looks like a fence).
// Track only pairs inserted by a command, never infer them from literal prose.
const pendingStyle = StateEffect.define<Style>();
const emptyPair = StateField.define<Style | null>({
  create: () => null,
  update(value, transaction) {
    const pending = transaction.effects.find(effect => effect.is(pendingStyle));
    if (pending) return pending.value;
    return transaction.docChanged || transaction.selection ? null : value;
  },
});
export const markdownLanguage = new Language(facet, grammar, [emptyPair], 'markdown');
export type Level = 1 | 2 | 3 | 4 | 5 | 6;
export type LineAction = `heading-${Level}` | 'body' | 'quote' | 'ordered-list' | 'bullet-list' | 'task-list' | 'task-status';
export type MarkdownAction = Style | LineAction | 'clear' | 'code-block' | 'rule' | 'inline-math' | 'math-block' | 'mermaid';
export type InsertForm = { action: 'link' | 'image'; address: string; label: string } | { action: 'table'; rows: number; columns: number };
type Edit = { from: number; to: number; insert?: string };

function lineNumbers(state: EditorState) {
  const lines = new Set<number>();
  for (const { from, to } of state.selection.ranges) {
    const last = state.doc.lineAt(to > from && state.doc.lineAt(to).from === to ? to - 1 : to).number;
    for (let n = state.doc.lineAt(from).number; n <= last; n++) lines.add(n);
  }
  return lines;
}

function sourceLine(state: EditorState, tree: Tree, number: number) {
  const line = state.doc.line(number);
  const container = /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(line.text)![0];
  const list = /^(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[([ xX])\](?:[ \t]+|$))?/.exec(line.text.slice(container.length));
  const start = line.from + container.length, content = start + (list?.[0].length ?? 0);
  let node: SyntaxNode | null = tree.resolveInner(Math.min(content, line.to), content === line.to ? -1 : 1);
  let heading: SyntaxNode | null = null, code = false;
  while (node) {
    if (/^(?:ATX|Setext)Heading[1-6]$/.test(node.name)) heading = node;
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') code = true;
    node = node.parent;
  }
  return { line, container, start, content, list, heading, code,
    level: heading ? Number(heading.name.at(-1)) : 0,
    kind: !list ? null : list[1] !== undefined ? 'task-list' : /^\d/.test(list[0]) ? 'ordered-list' : 'bullet-list' };
}

function enclosing(tree: Tree, range: SelectionRange, style: Style) {
  for (let node: SyntaxNode | null = tree.resolveInner(range.from, 1); node; node = node.parent) {
    if (node.name !== styles[style][0] || !node.firstChild || !node.lastChild) continue;
    if (node.firstChild.to <= range.from && range.to <= node.lastChild.from) return node;
    // Selecting literal backticks intentionally quotes them with a longer fence.
    if (style !== 'inline-code' && node.from === range.from && node.to === range.to) return node;
  }
  return null;
}

function removeStyle(state: EditorState, node: SyntaxNode, edits: Edit[]) {
  let start = node.firstChild!.to, end = node.lastChild!.from;
  if (node.name === 'InlineCode') {
    const text = state.sliceDoc(start, end);
    if (text.startsWith(' ') && text.endsWith(' ') && text.trim()) { start++; end--; }
  }
  edits.push({ from: node.from, to: start }, { from: end, to: node.to });
}

function removeHeading(state: EditorState, node: SyntaxNode, edits: Edit[], prefix = '') {
  if (node.name.startsWith('Setext')) {
    const marker = state.doc.lineAt(node.lastChild!.from);
    edits.push({ from: marker.from - 1, to: marker.to });
    if (prefix) edits.push({ from: node.from, to: node.from, insert: prefix });
    return;
  }
  const raw = state.sliceDoc(node.from, node.to);
  const leading = /^#{1,6}[ \t]*/.exec(raw)![0];
  edits.push({ from: node.from, to: node.from + leading.length, insert: prefix });
  const tail = /[ \t]+#+[ \t]*$/.exec(raw.slice(leading.length));
  if (tail) edits.push({ from: node.to - tail[0].length, to: node.to });
}

function lineEdits(state: EditorState, tree: Tree, action: LineAction) {
  const lines = [...lineNumbers(state)].map(n => sourceLine(state, tree, n)).filter(row => !row.code);
  const edits: Edit[] = [];
  const remove = lines.every(row => action === 'quote' ? row.container.includes('>') : row.kind === action);
  const level = action === 'body' ? 0 : Number(action.slice(8));
  let ordinal = 0;
  for (const { line, start, content, list, heading, level: current, kind } of lines) {
    if (action === 'body' || action.startsWith('heading-')) {
      if (level === current) continue;
      const prefix = level ? '#'.repeat(level) + ' ' : '';
      if (heading) removeHeading(state, heading, edits, prefix);
      else edits.push({ from: content, to: content, insert: prefix });
    } else if (action === 'quote') {
      const indent = line.text.match(/^[ \t]*/)![0].length, from = line.from + indent;
      if (remove) edits.push({ from, to: from + (line.text[indent + 1] === ' ' ? 2 : 1) });
      else if (line.text[indent] !== '>') edits.push({ from, to: from, insert: '> ' });
    } else if (action === 'task-status') {
      if (kind !== 'task-list') continue;
      const from = start + list![0].indexOf('[') + 1;
      edits.push({ from, to: from + 1, insert: list![1] === ' ' ? 'x' : ' ' });
    } else {
      if (kind === action && !remove && action !== 'ordered-list') continue;
      const insert = remove ? '' : action === 'ordered-list' ? `${++ordinal}. ` : action === 'task-list' ? '- [ ] ' : '- ';
      edits.push({ from: start, to: content, insert });
    }
  }
  return edits;
}

function clearEdits(state: EditorState, tree: Tree) {
  const edits: Edit[] = [];
  for (const range of state.selection.ranges) {
    tree.iterate({ from: range.from, to: range.to, enter(ref) {
      if (['Link', 'Image', 'FencedCode', 'CodeBlock', 'Table'].includes(ref.name)) return false;
      if (!Object.values(styles).some(([name]) => name === ref.name)) return;
      const node = ref.node;
      if ((range.from <= node.from && range.to >= node.to) ||
          (node.firstChild!.to <= range.from && range.to <= node.lastChild!.from)) removeStyle(state, node, edits);
    } });
  }
  for (const number of lineNumbers(state)) {
    const { line, code, heading, content } = sourceLine(state, tree, number);
    if (code || !state.selection.ranges.some(r => r.from <= line.from && r.to >= line.to)) continue;
    if (heading) removeHeading(state, heading, edits);
    const from = line.from + line.text.match(/^[ \t]*/)![0].length;
    if (from < content) edits.push({ from, to: content });
  }
  return edits;
}

function editSpec(state: EditorState, edits: Edit[]): TransactionSpec {
  // Multiple carets can touch the same delimiter or setext heading.
  const unique = new Map(edits.map(edit => [`${edit.from}:${edit.to}`, edit]));
  const changes = state.changes([...unique.values()].sort((a, b) => a.from - b.from || a.to - b.to));
  return { changes, selection: state.selection.map(changes, 1) };
}

function styleSpec(state: EditorState, tree: Tree, style: Style): TransactionSpec {
  if (state.field(emptyPair, false) === style) {
    const { head } = state.selection.main;
    return editSpec(state, [{ from: head - styles[style][1].length, to: head + styles[style][2].length }]);
  }
  const targets = state.selection.ranges.map(range => enclosing(tree, range, style));
  if (targets.every(node => node !== null)) {
    const edits: Edit[] = [];
    for (const node of targets) removeStyle(state, node, edits);
    return editSpec(state, edits);
  }
  const spec = state.changeByRange(range => {
    if (enclosing(tree, range, style)) return { range };
    const text = state.sliceDoc(range.from, range.to);
    if (style === 'inline-code') {
      const delimiter = fence(text, 1), pad = /^`|`$|^ .* $/s.test(text) ? ' ' : '';
      return wrap(range, text, delimiter + pad, pad + delimiter);
    }
    return wrapTrimmed(range, text, styles[style][1], styles[style][2]);
  });
  return state.selection.main.empty && state.selection.ranges.length === 1
    ? { ...spec, effects: pendingStyle.of(style) } : spec;
}

function fence(text: string, minimum: number) {
  for (const run of text.matchAll(/`+/g)) minimum = Math.max(minimum, run[0].length + 1);
  return '`'.repeat(minimum);
}

function wrap(range: SelectionRange, text: string, before: string, after: string) {
  const from = range.from + before.length, to = from + text.length;
  return {
    changes: { from: range.from, to: range.to, insert: before + text + after },
    range: range.anchor <= range.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from),
  };
}

function wrapTrimmed(range: SelectionRange, text: string, before: string, after: string) {
  // Markdown emphasis and $…$ don't activate when their inner edges are spaces.
  if (!text.trim()) return wrap(range, text, before, after);
  const left = text.length - text.trimStart().length, right = text.trimEnd().length;
  return wrap(range, text.slice(left, right), text.slice(0, left) + before, after + text.slice(right));
}

function insertion(state: EditorState, action: InsertForm | 'code-block' | 'rule' | 'mermaid' | 'inline-math' | 'math-block') {
  return state.changeByRange(range => {
    const text = state.sliceDoc(range.from, range.to);
    if (typeof action === 'object' && action.action !== 'table') {
      const label = (action.label || text || (action.action === 'link' ? action.address : ''))
        .replace(/[\\[\]]/g, '\\$&').replace(/\n/g, ' ');
      const url = action.address.replace(/[\s<>()\\]/gu, ch => ch === '(' ? '%28' : ch === ')' ? '%29' : encodeURIComponent(ch));
      const insert = `${action.action === 'image' ? '!' : ''}[${label}](${url})`;
      return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(range.from + insert.length) };
    }
    if (action === 'inline-math') return wrapTrimmed(range, text, '$', '$');
    const start = range.from === state.doc.lineAt(range.from).from, end = range.to === state.doc.lineAt(range.to).to;
    const lead = start ? '' : '\n', tail = end ? '' : '\n';
    if (action === 'code-block' || action === 'math-block') {
      const mark = action === 'code-block' ? fence(text, 3) : '$$';
      return wrap(range, text, lead + mark + '\n', '\n' + mark + tail);
    }
    // Standalone structures insert after the selection; never discard existing prose.
    const pos = range.to;
    const before = state.sliceDoc(Math.max(0, pos - 2), pos);
    const prefix = !pos || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const suffix = state.sliceDoc(pos, pos + 1) === '\n' ? '\n' : '\n\n';
    let block = '---', offset = block.length + suffix.length, length = 0;
    if (action === 'mermaid') {
      block = '```mermaid\nflowchart LR\n    A[Start] --> B[End]\n```';
      offset = block.indexOf('Start'); length = 5;
    } else if (typeof action === 'object') {
      const row = (cell: string) => '|' + ` ${cell} |`.repeat(action.columns);
      block = [row(''), row('---'), ...Array<string>(action.rows - 1).fill(row(''))].join('\n');
      offset = 2;
    }
    const cursor = pos + prefix.length + offset;
    return { changes: { from: pos, insert: prefix + block + suffix }, range: EditorSelection.range(cursor, cursor + length) };
  });
}

/** Mounted views reuse CodeMirror's incremental parse. Standalone command tests
 * and buffers without a language use the same grammar directly. */
export function markdownTree(state: EditorState) {
  return state.facet(language) === markdownLanguage
    ? ensureSyntaxTree(state, state.selection.ranges.at(-1)!.to, 15)
    : grammar.parse(new DocInput(state.doc));
}

export function markdownStatus(state: EditorState, tree: Tree) {
  const checked: string[] = [];
  const pending = state.field(emptyPair, false);
  let level: number | undefined, hasTask = false, code = false;
  for (const number of lineNumbers(state)) {
    const row = sourceLine(state, tree, number);
    code ||= row.code && !pending;
    hasTask ||= !row.code && row.kind === 'task-list';
    level = level === undefined || row.level === level ? row.level : -1;
    if (level === -1 && hasTask && code) break;
  }
  if (!code && level !== -1) checked.push(level ? `heading-${level}` : 'body');
  if (!code) {
    for (const style of Object.keys(styles) as Style[]) {
      if (pending === style || state.selection.ranges.every(range => enclosing(tree, range, style))) checked.push(style);
    }
  }
  return { checked, hasTask, code };
}

export function markdownSpec(state: EditorState, tree: Tree, action: MarkdownAction | InsertForm): TransactionSpec {
  if (typeof action === 'object' || action === 'code-block' || action === 'inline-math' || action === 'math-block' || action === 'rule' || action === 'mermaid') {
    return insertion(state, action);
  }
  if (Object.hasOwn(styles, action)) return styleSpec(state, tree, action as Style);
  const pending = state.field(emptyPair, false);
  if (action === 'clear' && pending) return styleSpec(state, tree, pending);
  return editSpec(state, action === 'clear' ? clearEdits(state, tree) : lineEdits(state, tree, action as LineAction));
}
