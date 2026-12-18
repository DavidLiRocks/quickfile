import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { BufferStore, EDITOR_LIMITS } from '../../src/editor/buffers';
import { executeSourceCommand as run, type SourceCommand } from '../../src/editor/commands';
import { markdownStatus, markdownTree, type MarkdownAction } from '../../src/editor/markdown-tools';
function fixture(value: string, kind: 'markdown' | 'html' | 'text' = 'markdown', writable = true, limits = EDITOR_LIMITS) {
  const store = new BufferStore(limits); store.open({ documentId: 'a', bytes: new TextEncoder().encode(value), writable, kind, baseVersion: 'base', extensions: [EditorState.allowMultipleSelections.of(true)] });
  store.apply('a', { selection: EditorSelection.range(0, value.length) }); return store;
}
const text = (s: BufferStore) => s.get('a').state.doc.toString();
const select = (s: BufferStore, anchor: number, head = anchor) => s.apply('a', { selection: { anchor, head } });
function status(s: BufferStore) {
  const { state } = s.get('a');
  return markdownStatus(state, markdownTree(state)!);
}
const tool = (s: BufferStore, action: MarkdownAction) => run(s, 'a', { type: 'markdown', action });
describe('Markdown menu commands', () => {
  it('tracks mixed paragraphs, fenced code, and headings through undo, redo and body', () => {
    const s = fixture('## **Title**\nprose\n```\n# code\n```');
    expect(status(s).checked).toEqual([]);
    select(s, 6); expect(status(s).checked).toEqual(['heading-2', 'bold']);
    tool(s, 'heading-2'); expect(s.get('a').revision).toBe(0);
    tool(s, 'body'); expect(text(s)).toMatch(/^\*\*Title\*\*/);
    expect(status(s).checked).toEqual(['body', 'bold']);
    s.undo('a'); expect(status(s).checked).toContain('heading-2');
    s.redo('a'); expect(status(s).checked).toContain('body');
    select(s, text(s).indexOf('# code') + 3);
    expect(status(s)).toMatchObject({ code: true, checked: [] });
    tool(s, 'heading-1'); expect(text(s)).toContain('\n# code\n');
  });
  it('retains list and quote containers; recognizes closing hashes and setext headings', () => {
    const s = fixture('> ## Title ##\n\nSubtitle\n---');
    select(s, 7); expect(status(s).checked).toEqual(['heading-2']);
    tool(s, 'body'); expect(text(s)).toMatch(/^> Title\n/);
    select(s, 11); expect(status(s).checked).toEqual(['heading-2']);
    tool(s, 'heading-4'); expect(text(s)).toBe('> Title\n\n#### Subtitle');
  });
  it('toggles just the requested enclosing style from a caret', () => {
    const s = fixture('***word***');
    select(s, 5); expect(status(s).checked).toEqual(['body', 'bold', 'italic']);
    tool(s, 'bold'); expect(text(s)).toBe('*word*');
    expect(s.get('a').state.selection.main.head).toBe(3);
    tool(s, 'italic'); expect(text(s)).toBe('word');
  });
  it.each(['bold','italic','highlight','strike','sup','sub','inline-code'] as const)('toggles selected %s without stacking wrappers', style => {
    const s = fixture('中文');
    tool(s, style); expect(status(s).checked).toEqual(['body', style]);
    tool(s, style); expect(text(s)).toBe('中文');
    s.undo('a'); expect(status(s).checked).toContain(style);
  });
  it('converts lists, toggles task status, and removes only one quote prefix', () => {
    const s = fixture('- a\n- b');
    tool(s, 'ordered-list'); expect(text(s)).toBe('1. a\n2. b');
    tool(s, 'task-list'); expect(text(s)).toBe('- [ ] a\n- [ ] b');
    tool(s, 'task-status'); expect(text(s)).toBe('- [x] a\n- [x] b');
    tool(s, 'task-list'); expect(text(s)).toBe('a\nb');
    tool(s, 'quote'); tool(s, 'quote'); expect(text(s)).toBe('a\nb');
  });
  it('clears selected marks but preserves standalone links, images and fenced code', () => {
    const s = fixture('## ***Title***\n> ==words== [**link**](url) ![x](a.png)\n```\n**literal**\n```');
    tool(s, 'clear'); expect(text(s)).toBe('Title\nwords [**link**](url) ![x](a.png)\n```\n**literal**\n```');
    s.undo('a'); expect(s.get('a').dirty).toBe(false);
  });
  it('adds isolated blocks and a table with the caret in its first cell', () => {
    const s = fixture('hello');
    select(s, 5); tool(s, 'rule'); expect(text(s)).toBe('hello\n\n---\n\n');
    run(s, 'a', { type: 'markdown', action: { action: 'table', rows: 2, columns: 2 } });
    expect(text(s)).toContain('|  |  |\n| --- | --- |\n|  |  |');
    expect(s.get('a').state.selection.main.head).toBe(text(s).indexOf('|') + 2);
  });
  it('inserts links and images without treating label brackets or path parentheses as syntax', () => {
    const s = fixture('a[b]');
    run(s, 'a', { type: 'markdown', action: { action: 'image', address: 'a b(c).png', label: '' } });
    expect(text(s)).toBe('![a\\[b\\]](a%20b%28c%29.png)');
  });
  it('keeps whitespace outside emphasis and toggles a selection including its markers', () => {
    const s = fixture(' hello ');
    tool(s, 'bold'); expect(text(s)).toBe(' **hello** ');
    select(s, 1, 10); expect(status(s).checked).toContain('bold');
    tool(s, 'bold'); expect(text(s)).toBe(' hello ');
  });
  it('prepares editable Mermaid and math snippets and preserves selected prose', () => {
    const s = fixture(' x+y ');
    tool(s, 'inline-math'); expect(text(s)).toBe(' $x+y$ ');
    s.undo('a'); tool(s, 'math-block'); expect(text(s)).toBe('$$\n x+y \n$$');
    s.undo('a'); tool(s, 'mermaid'); expect(text(s)).toContain(' x+y \n\n```mermaid\nflowchart LR');
    const { state } = s.get('a');
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('Start');
  });
});
describe('atomic source commands', () => {
  it.each<[SourceCommand, string]>([
    [{ type: 'markdown', action: 'bold' }, '**word**'], [{ type: 'markdown', action: 'italic' }, '*word*'],
    [{ type: 'markdown', action: 'link' }, '[word](url)'], [{ type: 'markdown', action: 'inline-code' }, '`word`'],
    [{ type: 'markdown', action: 'code-block' }, '```\nword\n```'], [{ type: 'heading', level: 3 }, '### word'],
    [{ type: 'markdown', action: 'quote' }, '> word'], [{ type: 'markdown', action: 'bullet-list' }, '- word'],
    [{ type: 'markdown', action: 'ordered-list' }, '1. word'],
  ])('%j edits source and undoes in one group', (command, expected) => {
    const s = fixture('word'); expect(run(s, 'a', command).accepted).toBe(true); expect(text(s)).toBe(expected); expect(s.get('a').revision).toBe(1);
    s.undo('a'); expect(text(s)).toBe('word'); expect(s.get('a').dirty).toBe(false); s.redo('a'); expect(text(s)).toBe(expected);
  });
  it('wraps backwards and multiple selections; blank selections put the cursor inside', () => {
    const s = fixture('one two'); s.apply('a', { selection: EditorSelection.create([EditorSelection.range(3, 0), EditorSelection.range(4, 7)]) });
    expect(run(s, 'a', { type: 'markdown', action: 'bold' }).accepted).toBe(true); expect(text(s)).toBe('**one** **two**'); expect(s.get('a').state.selection.ranges).toHaveLength(2); expect(s.get('a').state.selection.main.anchor).toBeGreaterThan(s.get('a').state.selection.main.head);
    const blank = fixture(''); run(blank, 'a', { type: 'html-tag', tag: 'b' }); expect(text(blank)).toBe('');
    run(blank, 'a', { type: 'markdown', action: 'bold' }); expect(text(blank)).toBe('****'); expect(blank.get('a').state.selection.main.head).toBe(2);
  });
  it('prefixes all selected lines once, excludes an end at the next line start and replaces headings', () => {
    const s = fixture('# a\nb\nc'); s.apply('a', { selection: { anchor: 0, head: 6 } });
    run(s, 'a', { type: 'heading', level: 2 }); expect(text(s)).toBe('## a\n## b\nc'); s.undo('a');
    run(s, 'a', { type: 'markdown', action: 'ordered-list' }); expect(text(s)).toBe('1. # a\n2. b\nc'); s.undo('a'); expect(text(s)).toBe('# a\nb\nc');
  });
  it('wraps HTML source; rejects void or injected tag names and preserves readonly content', () => {
    const s = fixture('中文', 'html'); run(s, 'a', { type: 'html-tag', tag: 'section' }); expect(text(s)).toBe('<section>中文</section>'); s.undo('a'); expect(text(s)).toBe('中文');
    for (const tag of ['img', 'x onclick="bad"', '/div', '']) expect(run(s, 'a', { type: 'html-tag', tag }).accepted).toBe(false);
    const ro = fixture('a', 'html', false); expect(run(ro, 'a', { type: 'html-tag', tag: 'b' })).toEqual({ accepted: false, reason: 'READ_ONLY' });
  });
  it('replaces source matches in one undo; adjacent matches work and stale/overlap ranges fail atomically', () => {
    const s = fixture('aaaa'); run(s, 'a', { type: 'replace', expectedRevision: 0, ranges: [{ from: 0, to: 2, text: 'b' }, { from: 2, to: 4, text: 'c' }] });
    expect(text(s)).toBe('bc'); s.undo('a'); expect(text(s)).toBe('aaaa');
    expect(run(s, 'a', { type: 'replace', expectedRevision: 0, ranges: [] }).accepted).toBe(false);
    expect(run(s, 'a', { type: 'replace', expectedRevision: 2, ranges: [{ from: 0, to: 3, text: '' }, { from: 2, to: 4, text: '' }] }).accepted).toBe(false); expect(text(s)).toBe('aaaa');
  });
  it('chooses valid code delimiters when selected source already contains backticks', () => {
    const s = fixture('`code`'); run(s, 'a', { type: 'markdown', action: 'inline-code' }); expect(text(s)).toBe('`` `code` ``');
    s.undo('a'); expect(text(s)).toBe('`code`');
    const fenced = fixture('```js\ncode\n```'); run(fenced, 'a', { type: 'markdown', action: 'code-block' }); expect(text(fenced)).toBe('````\n```js\ncode\n```\n````');
    fenced.undo('a'); expect(text(fenced)).toBe('```js\ncode\n```');
    const mid = fixture('hello word end'); mid.apply('a', { selection: { anchor: 6, head: 10 } }); run(mid, 'a', { type: 'markdown', action: 'code-block' });
    expect(text(mid)).toBe('hello \n```\nword\n```\n end'); mid.undo('a'); expect(text(mid)).toBe('hello word end');
  });
  it('insertion, formatting and quota failures retain the same transaction/undo boundary', () => {
    const s = fixture('a'); run(s, 'a', { type: 'insert', text: '中文' }); expect(text(s)).toBe('中文'); s.undo('a'); expect(text(s)).toBe('a');
    run(s, 'a', { type: 'format', expectedRevision: 2, text: 'formatted\r\n' }); expect(text(s)).toBe('formatted\n'); s.undo('a'); expect(text(s)).toBe('a');
    const limited = fixture('a', 'markdown', true, { ...EDITOR_LIMITS, documentBytes: 3 }); expect(run(limited, 'a', { type: 'markdown', action: 'bold' }).accepted).toBe(false); expect(text(limited)).toBe('a'); expect(limited.undo('a').accepted).toBe(false);
    s.beginComposition('a'); expect(run(s, 'a', { type: 'insert', text: 'x' })).toEqual({ accepted: false, reason: 'COMPOSING' }); s.endComposition('a');
  });
});
