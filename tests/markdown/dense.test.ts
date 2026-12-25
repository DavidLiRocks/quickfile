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
