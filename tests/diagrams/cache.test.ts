import { describe, expect, it } from 'vitest';
import { DiagramCache, diagramCacheKey, DIAGRAM_CACHE_BYTES, type CachedDiagram } from '../../src/renderers/diagrams/cache';
const diagram = (svg: string): CachedDiagram => ({ svg, nodes: 2, width: 100, height: 50, diagramType: 'flowchart', warnings: [] });
describe('bounded sanitized SVG cache', () => {
  it('counts UTF-8 bytes and evicts the least recently used source', () => {
    const cache = new DiagramCache(12);
    cache.set('a', diagram('中文')); cache.set('b', diagram('123456')); cache.get('a'); cache.set('c', diagram('abcdef'));
    expect(cache.get('b')).toBeUndefined(); expect(cache.get('a')?.svg).toBe('中文'); expect(cache.snapshot()).toMatchObject({ bytes: 12, entries: 2 });
  });
  it('replaces accounting, rejects oversized entries, and frees strings on clear', () => {
    const cache = new DiagramCache(10); cache.set('a', diagram('12345678')); cache.set('a', diagram('12'));
    expect(cache.snapshot().bytes).toBe(2); expect(cache.set('huge', diagram('x'.repeat(11)))).toBe(false);
    expect(cache.get('a')?.svg).toBe('12'); cache.clear(); expect(cache.snapshot().bytes).toBe(0);
  });
  it('never grows above 16 MiB and handles zero budget', () => {
    const cache = new DiagramCache(64 * 1024 * 1024);
    for (let i = 0; i < 20; i++) cache.set(String(i), diagram('x'.repeat(1024 * 1024)));
    expect(cache.snapshot()).toMatchObject({ bytes: DIAGRAM_CACHE_BYTES, entries: 16 });
    const zero = new DiagramCache(0); expect(zero.set('x', diagram('a'))).toBe(false);
  });
  it('keys exact source, engine/version, theme, fixed configuration, and sanitizer policy', async () => {
    const base = await diagramCacheKey('mermaid', 'flowchart LR\n A-->B', 'light');
    const keys = await Promise.all([
      diagramCacheKey('mermaid', 'flowchart LR\n A-->B', 'light'),
      diagramCacheKey('mermaid', 'flowchart LR\n A-->B ', 'light'), diagramCacheKey('mermaid', 'flowchart LR\n A-->B', 'dark'),
      diagramCacheKey('flow', 'flowchart LR\n A-->B', 'light'),
      diagramCacheKey('mermaid', 'flowchart LR\n A-->B', 'light', { engine: 'next' }),
      diagramCacheKey('mermaid', 'flowchart LR\n A-->B', 'light', { config: 'next' }),
      diagramCacheKey('mermaid', 'flowchart LR\n A-->B', 'light', { svgPolicy: 'next' }),
    ]);
    expect(keys[0]).toBe(base); expect(new Set(keys).size).toBe(7);
  });
  it('owns immutable warnings so a caller cannot mutate a cached result', () => {
    const cache = new DiagramCache(); const warnings = ['local fallback'];
    cache.set('x', { ...diagram('svg'), warnings }); warnings.push('late mutation');
    expect(cache.get('x')?.warnings).toEqual(['local fallback']); expect(Object.isFrozen(cache.get('x'))).toBe(true);
  });
});
