import { expect, it } from 'vitest';
import { assertInlineLayout, MARKDOWN_LAYOUT_LIMITS, MarkdownLayoutFailure } from '../../src/renderers/markdown/layout-budget';

const { inlineUnits, unbrokenInlineUnits } = MARKDOWN_LAYOUT_LIMITS;
const exactRun = '📖'.repeat(unbrokenInlineUnits / 2);

it('counts UTF-16 units at the unbroken limit and checks the entire run past it', () => {
  expect(exactRun.length).toBe(unbrokenInlineUnits);
  expect(() => assertInlineLayout(exactRun)).not.toThrow();
  for (const separator of [' ', '\n', '\u200b', '-', '/']) {
    expect(() => assertInlineLayout(exactRun + separator + exactRun)).not.toThrow();
  }
  for (const text of [exactRun + 'x', 'short ' + exactRun + 'xy', exactRun + 'x / short']) {
    expect(() => assertInlineLayout(text)).toThrowError(expect.objectContaining({
      detail: { limit: unbrokenInlineUnits, actual: unbrokenInlineUnits + 1 },
    }));
  }
});

it('reports the whole inline limit before the unbroken limit when both are exceeded', () => {
  const over = 'x'.repeat(inlineUnits + 1);
  expect(() => assertInlineLayout(over)).toThrowError(MarkdownLayoutFailure);
  expect(() => assertInlineLayout(over)).toThrowError(expect.objectContaining({
    detail: { limit: inlineUnits, actual: over.length },
  }));
});
