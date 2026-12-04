import { expect, it } from 'vitest';
import { parseMarkdownBytes } from '../../src/renderers/markdown/parser';
import { parseHtmlBytes } from '../../src/renderers/html/parser';
import { I18nService } from '../../src/i18n/service';
import { readFileSync } from 'node:fs';

it('Markdown worker returns author text/empty labels and locale-neutral diagram placeholders', async () => {
  const bytes = new TextEncoder().encode('# \n\n# Save\n\n```mermaid\ngraph TD\nA-->B\n```').buffer;
  const before = parseMarkdownBytes(bytes), i18n = new I18nService({ languages: ['en'] }); await i18n.setPreference('ar');
  const after = parseMarkdownBytes(bytes); expect(after).toEqual(before); expect(before.headings[0].label).toBe(''); expect(before.headings[1].label).toBe('Save');
  expect(before.chunks.join('')).not.toMatch(/图表待加载|未命名标题/);
});
it('HTML empty heading anchors remain based on source and do not depend on translated defaults', async () => {
  const text = '<html><body><h1 id="empty"></h1><h2>Save</h2><h1></h1></body></html>';
  const parse = () => parseHtmlBytes(new TextEncoder().encode(text).buffer, async () => { throw Error('RESOURCE_MISSING'); }, new AbortController().signal);
  const a = await parse(), i18n = new I18nService({ languages: ['en'] }); await i18n.setPreference('ar'); const b = await parse();
  expect(b.outline).toEqual(a.outline); expect(a.outline[0].label).toBe(''); expect(a.outline[0].target).toBeTruthy();
  expect(a.html).not.toContain('未命名标题');
});
it('parse workers keep locale and application singletons out of their import boundary', () => {
  for (const file of ['src/renderers/markdown/parser.ts', 'src/renderers/html/parser.ts']) expect(readFileSync(file, 'utf8')).not.toMatch(/from ['"][^'"]*(?:i18n|settings)/);
});
