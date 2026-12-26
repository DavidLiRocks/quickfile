import { describe, expect, it } from 'vitest';
import { BufferStore } from '../../src/editor/buffers';
import { canonicalParsed, chargedBytes, copyDiagram, copyOutline, MarkdownParseResultCache, MARKDOWN_PARSER_EPOCH, PARSE_CACHE_LIMITS, parseResultKey } from '../../src/renderers/markdown/parse-result-cache';
import type { ParsedMarkdown } from '../../src/renderers/markdown/model';

const key = (documentId = 'doc', revision = 0, baseVersion = 'base0') => ({ parserEpoch: MARKDOWN_PARSER_EPOCH, documentId, revision, baseVersion });
const signal = () => new AbortController().signal;
const parsed = (text = 'x'): ParsedMarkdown => ({ text, lineStarts: [0], chunks: [`<p>${text}</p>`], blocks: [], headings: [], outline: [], resources: [], diagrams: [] });
describe('production bounded pure Markdown parse cache', () => {
  it('captures base/revision/text from the same real BufferStore record, including dirty/save baseline changes', () => {
    const buffers = new BufferStore(); buffers.open({ documentId: 'doc', kind: 'markdown', baseVersion: 'base0', writable: true, bytes: new TextEncoder().encode('x') });
    expect(buffers.capturePreview('doc')).toMatchObject({ documentId: 'doc', bufferRevision: 0, baseVersion: 'base0', text: 'x' });
    buffers.apply('doc', { changes: { from: 1, insert: 'draft' } });
    const snapshot = buffers.capturePreview('doc'); expect(parseResultKey(snapshot)).toEqual(key('doc', 1)); expect(snapshot.text).toBe('xdraft');
    const saved = buffers.captureSave('doc'); buffers.acknowledgeSaved(saved, 'base1');
    expect(parseResultKey(buffers.capturePreview('doc'))).toEqual(key('doc', 1, 'base1'));
  });
  it('full revision/base/epoch/doc and exactText are required; hits share only the canonical private graph', () => {
    const cache = new MarkdownParseResultCache(), original = parsed(), s = signal();
    expect(cache.lookup(key(), 'x', s)).toBeUndefined(); expect(cache.admit(key(), 'x', original, s)).toBe(true);
    const canonical = cache.lookup(key(), 'x', s)!; expect(canonical).not.toBe(original); expect(cache.lookup(key(), 'x', s)).toBe(canonical);
    original.chunks[0] = 'caller mutation'; expect(canonical.chunks[0]).toBe('<p>x</p>'); expect(Object.isFrozen(original)).toBe(false);
    for (const changed of [key('other'), key('doc', 1), key('doc', 0, 'base1'), { ...key(), parserEpoch: 'other' }]) {
      cache.admit(key(), 'x', parsed(), s); expect(cache.lookup(changed, 'x', s)).toBeUndefined();
    }
    cache.admit(key(), 'x', parsed(), s); expect(cache.lookup(key(), 'x\r\n', s)).toBeUndefined(); expect(cache.size).toBe(0);
  });
  it.each([undefined, '', null, 12])('legacy/Quick Look missing or invalid base %s bypasses without fabricating a key', baseVersion => {
    const snapshot = { documentId: 'ql', bufferRevision: 0, kind: 'markdown' as const, language: null, text: 'x', baseVersion };
    expect(parseResultKey(snapshot as never)).toBeUndefined();
    const cache = new MarkdownParseResultCache(); expect(cache.admit({ ...key(), baseVersion } as never, 'x', parsed(), signal())).toBe(false); expect(cache.size).toBe(0);
  });
  it('invalid revisions/epoch/empty ID and parsed text mismatch do not enter', () => {
    const cache = new MarkdownParseResultCache();
    for (const k of [key(''), key('doc', -1), key('doc', .5), { ...key(), parserEpoch: '' }]) expect(cache.admit(k, 'x', parsed(), signal())).toBe(false);
    expect(cache.admit(key(), 'different', parsed(), signal())).toBe(false); expect(cache.size).toBe(0);
  });
  it('keeps one revision per document and the fixed24-entry LRU', () => {
    const cache = new MarkdownParseResultCache(), s = signal();
    for (let revision = 0; revision < 100; revision++) { cache.admit(key('doc', revision), 'x', parsed(), s); expect(cache.size).toBe(1); }
    cache.dispose(); const other = new MarkdownParseResultCache();
    for (let i = 0; i < 24; i++) other.admit(key(String(i)), 'x', parsed(), s);
    other.lookup(key('0'), 'x', s); other.admit(key('24'), 'x', parsed(), s); expect(other.size).toBe(24);
    expect(other.lookup(key('0'), 'x', s)).toBeDefined(); expect(other.lookup(key('1'), 'x', s)).toBeUndefined();
  });
  it('charges text/model/key fields and enforces16MiB/1MiB without changing limits', () => {
    const cache = new MarkdownParseResultCache(), s = signal(), text = 'x'.repeat(150_000);
    for (let i = 0; i < 24; i++) { expect(cache.admit(key(String(i)), text, parsed(text), s)).toBe(true); expect(cache.retainedCharge).toBeLessThanOrEqual(PARSE_CACHE_LIMITS.bytes); }
    expect(cache.size).toBeLessThan(24); expect(cache.admit(key('oversize'), 'x'.repeat(350_000), parsed('x'.repeat(350_000)), s)).toBe(false);
    expect(cache.admit(key('k'.repeat(600_000)), 'x', parsed(), s)).toBe(false);
  });
  it('skips model traversal and evicts the previous revision when the two text charges alone exceed the cap', () => {
    const cache = new MarkdownParseResultCache(), s = signal();
    expect(cache.admit(key(), 'x', parsed(), s)).toBe(true);
    const text = 'x'.repeat(PARSE_CACHE_LIMITS.entryBytes / 4 + 1), model = parsed(text);
    let visited = false;
    Object.defineProperty(model, 'chunks', { enumerable: true, get() { visited = true; return []; } });
    expect(cache.admit(key('doc', 1), text, model, s)).toBe(false);
    expect(visited).toBe(false);
    expect(cache.lookup(key(), 'x', s)).toBeUndefined();
    expect(cache.retainedCharge).toBe(0);
  });
  it('abort/late admission/dispose are bounded and retain no late data', () => {
    const cache = new MarkdownParseResultCache(), abort = new AbortController(); abort.abort();
    expect(() => cache.admit(key(), 'x', parsed(), abort.signal)).toThrowError(DOMException);
    expect(cache.size).toBe(0); cache.admit(key(), 'x', parsed(), signal()); cache.dispose(); cache.dispose();
    expect(cache.size).toBe(0); expect(cache.retainedCharge).toBe(0); expect(() => cache.lookup(key(), 'x', signal())).toThrowError(DOMException);
  });
  it('built-in owned graph may transfer, custom graph clones once, external outline/target/diagram copies stay mutable', () => {
    const original = parsed(); original.outline = [{ id: 'h', label: 'H', level: 1, target: { kind: 'markdown', blockId: 'h', sourceLine: 0 }, children: [{ id: 'n', label: 'N', level: 2, target: null, children: [] }] }];
    original.diagrams = [{ id: 'd', language: 'mermaid', source: 'graph TD;A-->B', sourceLine: 0, endLineExclusive: 3 }];
    const owned = canonicalParsed(original); expect(Object.isFrozen(original)).toBe(false); expect(Object.isFrozen(owned.outline[0].target!)).toBe(true); expect(canonicalParsed(owned)).toBe(owned);
    const outline = copyOutline(owned.outline), diagram = copyDiagram(owned.diagrams[0]); (outline[0].target as { sourceLine: number }).sourceLine = 99; (outline[0].children[0] as { label: string }).label = 'mutated'; diagram.source = 'mutated';
    expect(owned.outline[0].target).toMatchObject({ sourceLine: 0 }); expect(owned.outline[0].children[0].label).toBe('N'); expect(owned.diagrams[0].source).toBe('graph TD;A-->B');
    const transferred = parsed(); expect(canonicalParsed(transferred, true)).toBe(transferred); expect(Object.isFrozen(transferred)).toBe(true);
  });
  it('nonplain/cyclic graphs are refused, not retained or silently undercharged', () => {
    expect(() => chargedBytes({ lease: new Map() })).toThrow(/NON_PLAIN/); const cycle: { self?: object } = {}; cycle.self = cycle; expect(() => chargedBytes(cycle)).toThrow(/NON_PLAIN/);
    const value = parsed() as any; value.extra = cycle; const cache = new MarkdownParseResultCache(); expect(cache.admit(key(), 'x', value, signal())).toBe(false); expect(cache.retainedCharge).toBe(0);
  });
});

describe('diagram output owned by an exact Markdown cache entry', () => {
  const svg = Object.freeze({ svg: '<svg/>', width: 42, height: 30, nodes: 1, diagramType: 'flowchart', warnings: Object.freeze([]) });
  function diagramModel() {
    const model = parsed();
    model.diagrams = [{ id: 'd', language: 'mermaid', source: 'graph TD;A-->B', sourceLine: 0, endLineExclusive: 3 }];
    return canonicalParsed(model);
  }

  it('binds only on exact hits and successful admissions, without a second lookup from late work', () => {
    const cache = new MarkdownParseResultCache(), model = diagramModel(), s = signal();
    expect(cache.admitPreview(key(), 'different', model, s)).toBeUndefined();
    expect(cache.admitPreview(key(), 'x', parsed(), s)).toBeUndefined();
    const original = cache.admitPreview(key(), 'x', model, s)!;
    const initial = cache.retainedCharge;
    expect(original.remember('light', svg)).toBe(true);
    const charged = cache.retainedCharge;
    expect(charged).toBeGreaterThan(initial);
    expect(original.remember('light', svg)).toBe(false);
    expect(cache.retainedCharge).toBe(charged);
    const abort = new AbortController();
    const read = cache.lookupPreview(key(), 'x', abort.signal)!.outputs!;
    expect(read.get('light')).toEqual(svg);
    expect(read.get('dark')).toBeUndefined();
    abort.abort();
    expect(read.get('light')).toBeUndefined();
    expect(read.remember('dark', svg)).toBe(false);
    const other = cache.admitPreview(key('other'), 'x', model, s)!;
    expect(other.get('light')).toBeUndefined();
    const replacement = key('doc', 1, 'new');
    const next = cache.admitPreview(replacement, 'x', model, s)!;
    expect(next.get('light')).toBeUndefined();
    expect(next.remember('dark', svg)).toBe(true);
    expect(original.get('light')).toBeUndefined();
    expect(original.remember('light', svg)).toBe(false);
    expect(cache.lookupPreview(replacement, 'x', s)!.outputs!.get('dark')).toEqual(svg);
    const fresh = cache.admitPreview(replacement, 'x', model, s)!;
    expect(next.remember('light', svg)).toBe(false);
    expect(fresh.get('dark')).toBeUndefined();
    expect(cache.lookupPreview(replacement, 'x\r\n', s)).toBeUndefined();
    expect(fresh.remember('light', svg)).toBe(false);
    cache.dispose();
    expect(other.remember('dark', svg)).toBe(false);
    expect(cache.retainedCharge).toBe(0);
  });

  it('keeps the parse within both budgets and drops its outputs on idle eviction', () => {
    const cache = new MarkdownParseResultCache(), s = signal();
    const output = Object.freeze({ ...svg, svg: 'x'.repeat(347_000) });
    for (let i = 0; i < PARSE_CACHE_LIMITS.entries; i++) {
      const id = String(i), model = diagramModel();
      const store = cache.admitPreview(key(id), 'x', model, s)!;
      expect(store.remember('light', output)).toBe(true);
      expect(store.remember('dark', output)).toBe(false);
      expect(cache.retainedCharge).toBeLessThanOrEqual(PARSE_CACHE_LIMITS.bytes);
      expect(cache.lookup(key(id), 'x', s)).toBe(model);
    }
    const first = cache.lookupPreview(key('0'), 'x', s)!.outputs!;
    const total = cache.retainedCharge;
    // This fits the individual document but would exceed the shared budget.
    expect(first.remember('another', { ...svg, svg: 'x'.repeat(80_000) })).toBe(false);
    expect(cache.retainedCharge).toBe(total);
    expect(cache.size).toBe(PARSE_CACHE_LIMITS.entries);
    cache.lookup(key('1'), 'x', s); cache.lookup(key('2'), 'x', s);
    cache.prepareIdleTrim(['3'])();
    expect(first.get('light')).toBeUndefined();
    expect(first.remember('dark', svg)).toBe(false);
    expect(cache.size).toBe(3);
    expect(cache.retainedCharge).toBeLessThanOrEqual(3 * PARSE_CACHE_LIMITS.entryBytes);
  });
});
