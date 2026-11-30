import { describe, expect, it } from 'vitest';
import { LIMITS } from '../../src/domain/limits';
import { decodeMarkdown, parseMarkdownBytes } from '../../src/renderers/markdown/parser';
import { passiveHTML } from '../../src/renderers/markdown/safe-html';
import { isImageResourceCandidate, isRelativeImageReference } from '../../src/renderers/markdown/services';

const bytes = (s: string) => new TextEncoder().encode(s).buffer;
const parse = (s: string) => parseMarkdownBytes(bytes(s));

describe('UTF-8 and capacity', () => {
  it('strips BOM, normalizes CRLF/CR and preserves the last logical empty line', () => {
    const r = decodeMarkdown(bytes('\uFEFF中文\r\nx\ry\n'));
    expect(r.text).toBe('中文\nx\ny\n'); expect(r.lineStarts).toEqual([0, 3, 5, 7]);
  });
  it('rejects malformed UTF-8 instead of silently replacing bytes', () => {
    for (const input of [[0xc0, 0xaf], [0xe4, 0xb8], [0xff], [0xed, 0xa0, 0x80]]) expect(() => decodeMarkdown(new Uint8Array(input).buffer)).toThrow('UNSUPPORTED_ENCODING');
  });
  it('accepts exact byte/line limits and rejects one beyond', () => {
    expect(decodeMarkdown(bytes('x'.repeat(LIMITS.textBytes))).text.length).toBe(LIMITS.textBytes);
    expect(() => decodeMarkdown(new ArrayBuffer(LIMITS.textBytes + 1))).toThrow('FILE_TOO_LARGE');
    expect(decodeMarkdown(bytes('\n'.repeat(LIMITS.textLines - 1))).lineStarts.length).toBe(50_000);
    expect(() => decodeMarkdown(bytes('\n'.repeat(LIMITS.textLines)))).toThrow('TOO_MANY_LINES');
  });
  it('handles empty/no-heading documents and preflights excessive render nodes', () => {
    expect(parse('').lineStarts).toEqual([0]); expect(parse('ordinary text').outline).toEqual([]);
    expect(() => parse('# title\n'.repeat(20_000))).toThrow('TOO_MANY_NODES');
  });
});

describe('CommonMark, extensions, outlines and safe output', () => {
  it('supports references, tables, tasks, strike, fenced code without guessing unmarked diagrams', () => {
    const r = parse('# Hi *there*\n\n- [x] done\n- [ ] next\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n~~removed~~ [ref][x]\n\n[x]: ./other.md\n\n```\n# not a heading\n```\n');
    const html = r.chunks.join('');
    expect(html).toContain('<table'); expect(html).toContain('<s>removed</s>');
    expect(html.match(/type="checkbox"/g)).toHaveLength(2); expect(html).toContain('disabled checked');
    expect(html).not.toMatch(/\s(?:href|src)=/i); expect(r.resources[0]?.destination).toBe('./other.md');
    expect(r.headings.map(h => h.label)).toEqual(['Hi there']); expect(r.diagrams).toEqual([]);
  });
  it('builds h1–h6 hierarchy, skips levels, deduplicates colliding slugs, and ignores HTML/diagram headings', () => {
    const r = parse('# Repeat\n### Repeat\n## Repeat-1\n#### Four\n##### Five\n###### Six\n\n<h1>not outline</h1>\n\n```MERMAID title\n# not outline\n```');
    expect(r.headings.map(h => h.slug)).toEqual(['repeat', 'repeat-1', 'repeat-1-1', 'four', 'five', 'six']);
    expect(new Set(r.headings.map(h => h.id)).size).toBe(6);
    expect(r.outline[0]?.children.map(h => h.level)).toEqual([3, 2]);
    expect(r.outline[0]?.children[1]?.children[0]?.children[0]?.children[0]?.level).toBe(6);
    expect(r.diagrams[0]?.language).toBe('mermaid');
  });
  it('keeps nonoverlapping top-level ranges and splits nested diagram parents', () => {
    const r = parse('- before\n\n  ```dot\n  digraph { a -> b }\n  ```\n\n  after\n\n- next\n\n[ref]: ./missing.md\n\nend');
    expect(r.blocks.some(b => b.kind === 'diagram' && b.source.startLine === 2 && b.source.endLineExclusive === 5)).toBe(true);
    for (let i = 1; i < r.blocks.length; i++) expect(r.blocks[i]!.source.startLine).toBeGreaterThanOrEqual(r.blocks[i - 1]!.source.endLineExclusive);
    const diagram = r.blocks.find(b => b.kind === 'diagram')!;
    expect(r.blocks[0]?.end).toEqual({ nodeId: diagram.id, edge: 'top' });
    expect(r.blocks[2]?.start).toEqual({ nodeId: diagram.id, edge: 'bottom' });
    expect(r.blocks.every(b => b.source.endLineExclusive > b.source.startLine)).toBe(true);
  });
  it('uses content IDs that survive unrelated insertions and disambiguates repeats', () => {
    const a = parse('same\n\nsame\n\nlast'); const b = parse('new\n\nsame\n\nsame\n\nlast');
    expect(a.blocks.map(b => b.id)).toEqual(b.blocks.slice(1).map(b => b.id));
    expect(a.blocks[0]?.id).not.toBe(a.blocks[1]?.id);
  });
  it('deactivates Markdown and raw HTML URLs and discards active attributes/elements before DOM parsing', () => {
    const r = parse('![x](https://evil.test/x) [x](./next.md)\n\n<div id="ff-md-evil" style="background:url(https://evil.test)"><img src="https://evil.test/i" srcset="https://evil.test/j 2x" onerror="alert(1)"><iframe src="https://evil.test"></iframe><script>alert(1)</script><a href="javascript:alert(1)">go</a><svg><image href="https://evil.test/s"/></svg></div>');
    const html = r.chunks.join('');
    expect(html).not.toMatch(/\s(?:href|src|srcset|style|id|onerror)=/i);
    expect(html).not.toMatch(/<(?:script|iframe|svg|image)\b/i); expect(html).not.toContain('alert(1)');
    expect(r.resources).toHaveLength(4); expect(html).toContain('data-ff-resource=');
  });
  it('handles quoted tag delimiters, comments, entity destinations and malformed passive HTML safely', () => {
    const refs: string[] = [];
    const out = passiveHTML('<!-- <img src=x> --><p title="a > b" onclick=x>&lt;ok&gt;<img src="&#104;ttps://bad.test/x"><foo onload=x>text</foo></p><script x=" > ">bad()</script>', s => s.replace('&#104;', 'h'), (_kind, url) => { refs.push(url); return 'r0'; });
    expect(out).toContain('title="a &gt; b"'); expect(out).not.toContain('onclick'); expect(out).not.toContain('bad()'); expect(out).not.toContain('<foo'); expect(refs).toEqual(['https://bad.test/x']);
  });
  it('only registers diagrams from fences including deferred engines and aliases', () => {
    const languages = ['mermaid', 'dot', 'graphviz', 'flow', 'flowchart', 'sequence', 'sequence-diagram', 'plantuml', 'puml', 'd2', 'nomnoml'];
    const r = parse(languages.map(l => `\`\`\`${l} extra\na\n\`\`\``).join('\n\n'));
    expect(r.diagrams.map(d => d.language)).toEqual(languages); expect(r.blocks.every(b => b.kind === 'diagram')).toBe(true);
  });
  it('keeps image resolution explicitly local and rejects URLs, absolute paths and controls', () => {
    for (const url of ['https://bad', '//bad', 'data:x', 'file:/a', '/a', '\\a', '#a', 'a\u0000b', '  https://bad']) expect(isRelativeImageReference(url)).toBe(false);
    for (const path of ['./assets/a.png', 'images/a.svg', '../a.png']) expect(isRelativeImageReference(path)).toBe(true);
  });
  it('routes passive embedded image candidates to trusted validation without allowing arbitrary URL schemes', () => {
    for (const mime of ['png', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'x-icon', 'svg+xml']) {
      expect(isImageResourceCandidate(`data:image/${mime};base64,aGVsbG8=`)).toBe(true);
    }
    expect(isImageResourceCandidate('data:image/svg+xml;charset=utf-8,%3Csvg/%3E')).toBe(true);
    for (const url of ['https://bad.test/a.png', '//bad.test/a.png', 'file:/a.png', 'blob:fake', 'javascript:alert(1)', 'data:text/html,evil', 'data:image/html,evil', 'data:image/png', 'data:image/png;\nbase64,AAAA']) expect(isImageResourceCandidate(url)).toBe(false);
    expect(isImageResourceCandidate('./a.png')).toBe(true);
    const destination = 'data:image/png;base64,iVBORw0KGgo=';
    const r = parse(`![embedded](${destination})`);
    expect(r.resources[0]?.destination).toBe(destination); expect(r.chunks.join('')).not.toContain('src=');
  });
  it('parses inline and reference Markdown SVG data images as opaque image references', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"/>';
    const urls = [`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, `data:image/svg+xml,${encodeURIComponent(svg)}`];
    for (const destination of urls) {
      for (const markdown of [`![embedded](${destination})`, `![embedded][image]\n\n[image]: ${destination}`]) {
        const r = parse(markdown);
        expect(r.resources).toEqual([{ id: 'r0', kind: 'image', destination, label: 'embedded' }]);
        expect(r.chunks.join('')).toMatch(/<img\b[^>]*data-ff-resource="r0"/);
        expect(r.chunks.join('')).not.toMatch(/\s(?:src|href)=/i);
      }
    }
  });
  it('retains protocol checks when extending Markdown data image MIME candidates', () => {
    for (const url of ['javascript:alert(1)', 'vbscript:evil', 'data:text/html;base64,PHNjcmlwdD4=', 'data:image/html;base64,AAAA']) {
      const r = parse(`![blocked](${url}) [blocked](${url})`);
      expect(r.resources).toEqual([]); expect(r.chunks.join('')).not.toMatch(/<(?:img|a)\b/);
    }
    for (const mime of ['svg+xml', 'avif', 'bmp', 'x-icon', 'vnd.microsoft.icon']) {
      expect(parse(`![candidate](data:image/${mime};base64,AAAA)`).resources[0]?.kind).toBe('image');
    }
  });
});
