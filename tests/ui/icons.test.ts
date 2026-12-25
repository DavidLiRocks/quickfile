import { expect, test } from 'vitest';
import { parseFragment } from 'parse5';
import { iconNames, typeIconFor } from '../../src/ui/icons';

const assets = import.meta.glob<string>('../../src/assets/icons/**/*.svg', { eager: true, query: '?raw', import: 'default' });

test('every UI glyph resolves to a bundled icon', () => {
  const names = Object.keys(assets).map(path => path.split('/icons/')[1].slice(0, -4));
  expect(names.sort()).toEqual([...iconNames, 'indicators/check', 'indicators/chevron-down', 'indicators/arrow-up-right'].sort());
});

test('document icons group related extensions and let exact config names override the format', () => {
  const groups = {
    'type-markdown': 'readme.md NOTES.MARKDOWN',
    'type-html': 'site.htm index.HTML',
    'type-pdf': 'book.pdf',
    'plain-text': 'README LICENSE notes.txt notes.text',
    'type-config': '.env .gitignore user.ini user.conf user.cfg user.properties app.yaml app.YML app.toml package.json tsconfig.json jsconfig.json pom.xml',
    'type-table': 'report.csv data.TSV',
    'type-log': 'service.log',
    'type-json': 'data.json not-package.json',
    'type-xml': 'feed.xml',
    'type-javascript': 'app.js app.cjs app.mjs app.jsx',
    'type-typescript': 'app.ts app.cts app.mts app.tsx app.d.ts',
    'type-css': 'main.css',
    'type-python': 'main.py stub.pyi',
    'type-go': 'main.go',
  };
  for (const [expected, names] of Object.entries(groups)) {
    for (const displayName of names.split(' ')) {
      expect(typeIconFor({ displayName, kind: 'text', language: null }), displayName).toBe(expected);
    }
  }
});

test('filename takes precedence over language, then falls back to code or a blank file', () => {
  expect(typeIconFor({ displayName: 'package.json', kind: 'code', language: 'json' })).toBe('type-config');
  expect(typeIconFor({ displayName: 'view.tsx', kind: 'code', language: 'javascript' })).toBe('type-typescript');
  expect(typeIconFor({ displayName: 'script', kind: 'code', language: 'python' })).toBe('type-python');
  expect(typeIconFor({ displayName: 'script.xyz', kind: 'code', language: null })).toBe('type-code');
  expect(typeIconFor({ displayName: 'unknown.xyz', kind: 'text', language: null })).toBe('type-file');
  expect(typeIconFor({ displayName: '', kind: 'text', language: null })).toBe('type-file');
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
