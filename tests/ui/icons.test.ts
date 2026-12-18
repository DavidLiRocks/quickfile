import { expect, test } from 'vitest';
import { parseFragment } from 'parse5';
import { iconNames } from '../../src/ui/icons';

const assets = import.meta.glob<string>('../../src/assets/icons/**/*.svg', { eager: true, query: '?raw', import: 'default' });

test('every UI glyph resolves to a bundled icon', () => {
  const names = Object.keys(assets).map(path => path.split('/icons/')[1].slice(0, -4));
  expect(names.sort()).toEqual([...iconNames, 'indicators/check', 'indicators/chevron-down', 'indicators/arrow-up-right'].sort());
});

test('icon templates contain only theme-aware SVG geometry', () => {
  for (const [file, source] of Object.entries(assets)) {
    const { childNodes } = parseFragment(source.trim());
    expect(childNodes, file).toHaveLength(1);
    const [svg] = childNodes;
    if (svg.nodeName !== 'svg' || !('attrs' in svg)) throw new Error(file);
    expect(svg.attrs.find(attr => attr.name === 'viewBox')?.value, file).toBe('0 0 24 24');
    expect(source, file).toContain('currentColor');
    const queue = [...childNodes];
    for (const node of queue) {
      if (node.nodeName === '#text') continue;
      expect(['svg', 'g', 'path', 'rect', 'circle', 'line', 'polyline', 'ellipse'], file).toContain(node.nodeName);
      if (!('attrs' in node)) continue;
      for (const { name, value } of node.attrs) {
        expect(name, file).not.toMatch(/^(on|style|id|href)/i);
        if (name === 'stroke' || name === 'fill') expect(['currentColor', 'none'], file).toContain(value);
      }
      queue.push(...node.childNodes);
    }
  }
});
