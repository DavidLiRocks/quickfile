import { describe, expect, it } from 'vitest';
import { parseMarkdownBytes } from '../../src/renderers/markdown/parser';

const parse = (text: string) => parseMarkdownBytes(new TextEncoder().encode(text).buffer);
describe('offline Markdown math', () => {
  it('preserves TeX before emphasis/escape parsing and maps display blocks', () => {
    const parsed = parse('# Model $M_0$\n\nA $x_t^2 + \\alpha$ and \\(y_1\\).\n\n$$\n\\frac{a_1}{b_2} < 1\n$$\n\n\\[z_0\\]\n');
    expect(parsed.math?.map(m => [m.source, m.display])).toEqual([
      ['M_0', false], ['x_t^2 + \\alpha', false], ['y_1', false], ['\\frac{a_1}{b_2} < 1', true], ['z_0', true],
    ]);
    expect(parsed.headings[0]?.label).toBe('Model M_0');
    expect(parsed.math?.every(m => m.html.includes('katex') && m.html.includes('<math'))).toBe(true);
    for (const block of parsed.blocks) expect(parsed.chunks.join('')).toContain(`data-qf-node="${block.start.nodeId}"`);
  });
  it('keeps code, escaped dollars, currency and unmatched delimiters literal', () => {
    const parsed = parse('`$x$` and \\$5; $10 and $20; unmatched $z\n\n```tex\n$$x$$\n```\n\n$$\nunterminated\n\n# End');
    expect(parsed.math).toEqual([]); expect(parsed.headings.at(-1)?.label).toBe('End');
    expect(parsed.chunks.join('')).toContain('<code>$x$</code>');
  });
  it('never grants TeX HTML, links, images, shared macros or unbounded expansion', () => {
    const parsed = parse(String.raw`$\href{https://bad.invalid}{link}$ $\includegraphics{https://bad.invalid/image}$ $\htmlStyle{background:url(https://bad.invalid)}{x}$ $\gdef\shared{z}\shared$ $\shared$ $\def\a{\a}\a$`);
    expect(parsed.math).toHaveLength(6);
    const html = parsed.math!.map(m => m.html).join('');
    expect(html).not.toMatch(/<(?:a|img|style|script)\b|\s(?:href|src)=|style="[^"]*url\(/);
    expect(parsed.math?.at(-1)?.html).toContain('katex-error');
    expect(parsed.math?.at(-2)?.html).toContain('shared');
    expect(() => parse('$' + 'x'.repeat(8193) + '$')).toThrow('MARKDOWN_LAYOUT_LIMIT');
    expect(() => parse('$$' + 'x'.repeat(8193) + '$$')).toThrow('MARKDOWN_LAYOUT_LIMIT');
    expect(() => parse('$x$ '.repeat(5000))).toThrow('TOO_MANY_NODES');
  });
});
