import { expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import manifest from '../fixtures/preview-regressions/manifest.json';
import { parseHtmlBytes } from '../../src/renderers/html/parser';
import { parseMarkdownBytes } from '../../src/renderers/markdown/parser';
import { assertPassiveMermaid } from '../../src/renderers/diagrams/mermaid-policy';
const sha = (v: Uint8Array) => createHash('sha256').update(v).digest('hex');
const arrayBuffer = (v: Uint8Array): ArrayBuffer => Uint8Array.from(v).buffer;
function headings(items: readonly { children: readonly unknown[] }[]): number { return items.reduce((n, x) => n + 1 + headings(x.children as typeof items), 0); }
test('immutable originals retain supported CSS and accept all three passive sequence diagrams (parser layer only)', async () => {
  const entries: unknown[] = [];
  for (const fixture of manifest.fixtures) {
    const bytes = readFileSync(path.join('tests/fixtures/preview-regressions', fixture.file));
    expect(sha(bytes)).toBe(fixture.sha256); expect(bytes.length).toBe(fixture.bytes);
    const source = bytes.toString('utf8'); expect(source.split('\n').length - (source.endsWith('\n') ? 1 : 0)).toBe(fixture.lines);
    if (fixture.kind === 'html') {
      const deniedRequests: string[] = [];
      const parsed = await parseHtmlBytes(arrayBuffer(bytes), async reference => { deniedRequests.push(reference); throw new Error('M03_BASELINE_RESOURCE_DENIED'); }, new AbortController().signal);
      expect(headings(parsed.outline)).toBe(fixture.headings);
      expect(parsed.diagnostics).toEqual([]); expect(deniedRequests).toEqual([]);
      expect(parsed.html).not.toMatch(/<script\b/i); expect(parsed.localScripts?.length ?? 0).toBe(0);
      entries.push({ id: fixture.id, sha256: fixture.sha256, status: 'parser-regression-passed', headings: headings(parsed.outline), nodes: parsed.nodes, diagnostics: parsed.diagnostics, resourceDiagnostics: parsed.resourceDiagnostics, deniedRequests,
        callChain: 'parseHtmlBytes → structured rewriteCss → passive resources', installedWK: 'unverified', imagesAndLayout: 'unverified' });
    } else {
      const parsed = parseMarkdownBytes(arrayBuffer(bytes));
      expect(parsed.headings.length).toBe(fixture.headings); expect(parsed.diagrams.length).toBe(3);
      const diagrams = parsed.diagrams.map((diagram, index) => {
        try { assertPassiveMermaid(diagram.source); return { index: index + 1, status: 'input-policy-accepted', actualEngineAndSVG: 'unverified' }; }
        catch (error) { return { index: index + 1, status: 'input-policy-rejected', code: (error as Error).message, callChain: 'assertPassiveMermaid → non-connector < → DIAGRAM_ACTIVE_CONTENT', actualEngineAndSVG: 'not-reached' }; }
      });
      expect(diagrams.map(x => x.status)).toEqual(['input-policy-accepted', 'input-policy-accepted', 'input-policy-accepted']);
      entries.push({ id: fixture.id, sha256: fixture.sha256, status: 'parser-regression-passed', headings: parsed.headings.length, blocks: parsed.blocks.length, diagrams, installedWK: 'unverified', quickLook: 'unverified' });
    }
    // Parsing must never repair or rewrite the originals.
    expect(sha(readFileSync(path.join('tests/fixtures/preview-regressions', fixture.file)))).toBe(fixture.sha256);
  }
  // Historical pre-fix reports under m03-0-attachments remain immutable. Current
  // assertions now protect the corrected behavior; product/installed gates are M03-R.
  expect(entries).toHaveLength(3);
}, 15000);
