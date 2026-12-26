import { expect, it } from 'vitest';
import { ParagraphWindows } from '../../src/renderers/markdown/paragraph-window';
import { parseMarkdownBytes } from '../../src/renderers/markdown/parser';
import { denseMarkdown } from './dense';

it('releases the dense chunk lookup during a single mount without consuming the parsed groups', () => {
  const parsed = parseMarkdownBytes(new TextEncoder().encode(denseMarkdown()).buffer);
  const groups = parsed.paragraphWindows!;
  expect(groups).toHaveLength(1);
  const indices = Object.freeze(groups[0]);
  expect(indices).toHaveLength(6996);
  for (let mount = 0; mount < 2; mount++) {
    const windows = new ParagraphWindows(groups);
    const visited: number[] = [];
    for (let index = 0; index < parsed.chunks.length; index++) {
      if (windows.at(index)) visited.push(index);
    }
    expect(visited).toEqual(indices);
    expect(indices.some(index => windows.at(index) !== undefined)).toBe(false);
  }
});

it('keeps interleaved windows independent across gaps and rejects a changed body', () => {
  const windows = new ParagraphWindows([[1, 4, 8], [3, 5]]);
  const a = windows.at(1)!;
  expect(windows.at(2)).toBeUndefined();
  const b = windows.at(3)!;
  expect(a).not.toBe(b);
  expect(windows.at(4)).toBe(a);
  expect(windows.at(5)).toBe(b);
  expect(windows.at(8)).toBe(a);
  expect(a.clone('<p data-qf-node="qf-md-paragraph-a-0"><em>text</em></p>')).toBeUndefined();
  expect(() => a.clone('<p data-qf-node="qf-md-paragraph-a-1"><em>changed</em></p>')).toThrow('INVALID_PARAGRAPH_WINDOW');
});
