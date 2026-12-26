import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { parseMarkdownBytes } from '../../src/renderers/markdown/parser';
import { denseMarkdown } from './dense';

const parse = (text: string) => parseMarkdownBytes(new TextEncoder().encode(text).buffer);

it('retains every semantic block of the 1 MiB dense workload within the document budget', () => {
  const text = denseMarkdown();
  expect(createHash('sha256').update(text).digest('hex')).toBe('5721d58b7baaa4f57081093dbd8b9d9ac03e6dd3a361b265b357009437c7db3b');
  const parsed = parse(text);
  expect(parsed.text).toBe(text);
  expect(parsed.lineStarts).toHaveLength(22_744);
  expect(parsed.headings).toHaveLength(1750);
  expect(parsed.blocks).toHaveLength(1749 * 6 + 4);
  expect(parsed.resources).toHaveLength(1749);
  expect(parsed.chunks.at(-1)).toContain('EndBlock');
  const windows = parsed.paragraphWindows!;
  const clones = windows.flat().length - windows.length;
  // Every list except the final one immediately precedes a simple heading.
  // Process each such pair in one sanitizer document, keeping both siblings.
  expect(parsed.chunks.length - clones).toBeLessThanOrEqual(1755);
  const html = parsed.chunks.join('');
  expect([...html.matchAll(/data-qf-node="([^"]+)"/g)].map(match => match[1])).toEqual(parsed.blocks.map(block => block.id));
  expect([...html.matchAll(/data-qf-resource="([^"]+)"/g)].map(match => match[1])).toEqual(parsed.resources.map(resource => resource.id));
  expect(windows.flat().every(index => parsed.chunks[index].startsWith('<p ') && parsed.chunks[index].endsWith('</p>'))).toBe(true);
});

it('keeps dense sanitizer batches bounded and separates complex or open markup', () => {
  const heading = '## Heading\n\n';
  const text = 'one **bold** run\n\n'.repeat(9000) + heading.repeat(160) +
    '- [plain](#heading)\n\n' + heading + '- **formatted**\n\n' + heading +
    '<div>unclosed\n\n' + heading + '## *emphasis*\n';
  const { chunks, headings } = parse(text);
  expect(headings).toHaveLength(164);
  expect(chunks.some(chunk => chunk.includes('</ul><h2 '))).toBe(true);
  expect(chunks.every(chunk => (chunk.match(/<h2 /g) ?? []).length <= 16)).toBe(true);
  expect(chunks.find(chunk => chunk.includes('<strong>formatted'))).toMatch(/^<ul [^>]+>.*<\/ul>$/);
  expect(chunks.find(chunk => chunk.includes('unclosed'))).not.toContain('<h2');
  expect(chunks.at(-1)).toMatch(/^<h2 [^>]+><em>emphasis<\/em><\/h2>$/);
});

it('keeps an ordinary long article on the full DOM path and rejects unshareable excess', () => {
  expect(parse(('A **formatted** paragraph. ' + 'word '.repeat(220) + '\n\n').repeat(3500)).paragraphWindows).toBeUndefined();
  expect(() => parse('a **b** c\n\n'.repeat(12_500))).toThrow('TOO_MANY_NODES');
  expect(() => parse('[title](#abc) **bold**\n\n'.repeat(9000))).toThrow('TOO_MANY_NODES');
  expect(() => parse('- **value** [link](#dense)\n'.repeat(12_000))).toThrow('TOO_MANY_NODES');
});

it('charges every compact text node, every live wrapper and all math against one budget', () => {
  const exact = 'a **b** c\n\n'.repeat((50_000 - 256) / 4);
  expect(parse(exact).paragraphWindows?.[0]).toHaveLength(12_436);
  expect(() => parse(exact + '---\n')).toThrow('TOO_MANY_NODES');
  expect(() => parse(exact + '$x$')).toThrow('TOO_MANY_NODES');
});

it('admits an exact-budget table before the scroller is counted by the DOM pass', () => {
  const table = '| k |\n|---|\n| v |\n';
  const text = 'a **b** c\n\n'.repeat(12_431) + table;
  expect(parse(text).chunks.at(-1)).toContain('<table');
  expect(() => parse(text + '\n---')).toThrow('TOO_MANY_NODES');
});
