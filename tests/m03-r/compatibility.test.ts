import { describe, expect, it } from 'vitest';
import { rewriteCss } from '../../src/renderers/html/css';
import { HtmlResources, sanitizeSvg } from '../../src/renderers/html/resources';
import { parseHtmlBytes } from '../../src/renderers/html/parser';
import { assertPassiveMermaid, prepareMermaidRender, mermaidErrorMessage } from '../../src/renderers/diagrams/mermaid-policy';

const encoder = new TextEncoder();
async function cssResult(source: string, load: ConstructorParameters<typeof HtmlResources>[0] = async () => { throw new Error('RESOURCE_OUTSIDE_ROOT'); }) {
  const resources = new HtmlResources(load, new AbortController().signal, 0);
  return { output: await rewriteCss(source, resources, 'sheet-origin'), diagnostics: [...resources.resourceDiagnostics.values()] };
}
describe('M03-R structured custom values and local rejection', () => {
  it('preserves scoped, case-sensitive variables, nested/empty fallback, cycles and responsive overrides', async () => {
    const source = ':root{--Color:#123456;--color:blue;--size:clamp(12px,2vw,24px);--cycle:var(--next);--next:var(--cycle);--empty: }.local{--Color:red!important;color:var(--missing,var(--Color,green));margin:var(--empty,)}@media(max-width:800px){:root{--size:16px}}';
    const result = await cssResult(source);
    expect(result.diagnostics).toEqual([]);
    for (const text of ['--Color:#123456', '--color:blue', 'clamp(12px,2vw,24px)', '--cycle:var(--next)', '--next:var(--cycle)', '--empty: ', '.local{--Color:red!important', 'var(--missing,var(--Color,green))', 'var(--empty,)', '@media (max-width:800px)']) expect(result.output).toContain(text);
  });
  it('rejects opaque and malformed local values without erasing valid siblings or a whole sheet', async () => {
    for (const bad of ['--bad:{alpha:beta}', 'background:url(var(--url))', String.raw`--bad:U\52L(https://blocked.invalid/x)`]) {
      const result = await cssResult(`:root{--safe:red;${bad};--later:blue}p{color:var(--safe)}`);
      expect(result.output).toContain('--safe:red'); expect(result.output).toContain('--later:blue'); expect(result.output).toContain('color:var(--safe)');
      expect(result.output).not.toMatch(/alpha|blocked|url\(/); expect(result.diagnostics.some(d => d.code === 'CSS_INVALID')).toBe(true);
    }
  });
  it('removes remote/dangerous variables even unused or in fallback, including escaped functions', async () => {
    let loads = 0;
    const source = String.raw`:root{--a:url(https://blocked.invalid/a);--b:var(--absent,url(//blocked.invalid/b));--c:u\72l("https://blocked.invalid/c");--d:e\78pression(alert(1));--e:\69mage-set("https://blocked.invalid/e" 1x);--safe:green}p{color:var(--safe)}`;
    const result = await cssResult(source, async () => { loads++; throw new Error('RESOURCE_OUTSIDE_ROOT'); });
    expect(loads).toBe(0); expect(result.output).not.toMatch(/blocked|expression|image-set|url\(\)/); expect(result.output).toContain('--safe:green');
    for (const url of ['https://blocked.invalid/a', '//blocked.invalid/b', 'https://blocked.invalid/c', 'https://blocked.invalid/e']) expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'RESOURCE_REMOTE', reference: url, baseResourceId: 'sheet-origin' }));
  });
  it('retains inert strings and safely serializes closing-style text', async () => {
    const result = await cssResult(':root{--text:"https://text.invalid/inert";--close:"</style><script>inert</script>"}p::before{content:var(--text)}');
    expect(result.diagnostics).toEqual([]); expect(result.output).toContain('https://text.invalid/inert'); expect(result.output).not.toContain('<');
  });
  it('keeps safe supports conditions but rejects detached active/resource conditions locally', async () => {
    const safe = await cssResult(':root{--c:red}@supports (color:var(--c,blue)){p{color:var(--c)}}');
    expect(safe.diagnostics).toEqual([]); expect(safe.output).toContain('@supports (color:var(--c,blue))');
    for (const condition of ['background:url(https://bad.invalid/x)', String.raw`background:u\72l("https://bad.invalid/x")`, 'width:expression(alert(1))']) {
      const result = await cssResult(`@supports (${condition}){p{color:red}}p{color:green}`);
      expect(result.output).toBe('p{color:green}'); expect(result.diagnostics).not.toEqual([]);
    }
  });
  it('uses the defining imported stylesheet as the URL base and retains media applicability', async () => {
    const calls: Array<[string, string | null]> = [];
    const result = await cssResult('@import "child.css" screen;p{color:blue}', async (ref, base) => {
      calls.push([ref, base]);
      if (ref === 'child.css') { const b = encoder.encode(':root{--img:url(../outside.png);--safe:red}p{color:var(--safe)}'); return { resourceId: 'child-origin', role: 'style', mime: 'text/css', bytes: b.buffer, sizeBytes: b.length }; }
      throw new Error('RESOURCE_OUTSIDE_ROOT');
    });
    expect(calls).toEqual([['child.css', 'sheet-origin'], ['../outside.png', 'child-origin']]);
    expect(result.output).toContain('@media screen{:root{--safe:red}'); expect(result.output).toContain('p{color:blue}');
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'RESOURCE_OUTSIDE_ROOT', baseResourceId: 'child-origin' }));
  });
  it('rejects unsupported imports before reading and bounds nesting without treating strings as nesting', async () => {
    let loads = 0;
    for (const qualifier of ['layer(named)', 'supports(display:grid)']) {
      const result = await cssResult(`@import "child.css" ${qualifier};p{color:green}`, async () => { loads++; throw new Error('RESOURCE_MISSING'); });
      expect(result.output).toContain('color:green'); expect(result.output).not.toContain('@import');
    }
    expect(loads).toBe(0);
    expect((await cssResult(`p{--deep:${'f('.repeat(260)}red${')'.repeat(260)}}`)).diagnostics).toContainEqual(expect.objectContaining({ code: 'CSS_DEPTH' }));
    expect((await cssResult(`p{--literal:"${'('.repeat(300)}"}`)).diagnostics).toEqual([]);
  });
});

describe('M03-R passive sequence breaks and source positions', () => {
  for (const br of ['<br>', '<br/>', '<br />']) it(`allows ${br} only in sequence message/Note text`, () => {
    for (const text of [`A->>B: first${br}second`, `A-->>+B: first${br}second`, `A<<->>B: first${br}second`, `Note over A,B: first${br}second`, `Note left of A: "first${br}second"`, `Note right of B: first#59;${br}second`]) {
      const source = `sequenceDiagram\r\nparticipant A\r\nparticipant B\r\n${text}\r\n`;
      expect(() => assertPassiveMermaid(source)).not.toThrow(); expect(prepareMermaidRender(source).source).toBe(source);
    }
  });
  it('does not let quotes or backslashes hide a new sequence statement containing br', () => {
    for (const lead of ['A->>B: "text', 'A->>B: text\\', 'Note over A: "text', 'Note left of A: text\\']) {
      for (const tail of ['participant C as first<br/>second"', 'title first<br/>second', 'box first<br/>second', 'create participant C as first<br/>second']) {
        expect(() => assertPassiveMermaid(`sequenceDiagram\n${lead}; ${tail}`)).toThrow('DIAGRAM_ACTIVE_CONTENT');
      }
    }
  });
  it('allows exact passive br breaks in flowchart/graph labels while keeping all safety restrictions', () => {
    for (const br of ['<br>', '<br/>', '<br />', '<br  />', '<BR/>']) {
      for (const source of [`flowchart TD\nA[Salary Certificate${br}工资证明]\nA-->B`, `graph LR\nA["x${br}y"]`]) {
        expect(() => assertPassiveMermaid(source)).not.toThrow();
        const canonical = br === '<br>' || br === '<br/>' || br === '<br />' ? br : '<br/>';
        expect(prepareMermaidRender(source).source).toContain(canonical);
      }
    }
    for (const badFlow of ['A["x<br onload=1>y"]', 'A["x<br id=x/>y"]', 'A["x</br>y"]', 'A["<scr<br/>ipt>"]', 'A["x<br/>y"]; click A callback', 'A["<b>bold</b>"]']) {
      expect(() => assertPassiveMermaid(`flowchart LR\n${badFlow}`), badFlow).toThrow('DIAGRAM_ACTIVE_CONTENT');
    }
    expect(() => assertPassiveMermaid('flowchart LR\n%%{init:{}}%%\nA["x<br/>y"]')).not.toThrow();
    expect(() => assertPassiveMermaid('flowchart LR\n%%{init:{"securityLevel":"loose"}}%%\nA["x<br/>y"]')).toThrow('DIAGRAM_CONFIG_REJECTED');
  });
  it('does not admit attributes, active grammar, aliases or statement escapes', () => {
    const bad = ['Note over A: x<br onload="evil()">y', 'Note over A: x<br id=x/>y', 'Note over A: x</br>y', 'Note over A: x<br/>y<script>evil()</script>', 'Note over A: x<img src="https://bad.invalid">', 'participant A as x<br/>y', 'title x<br/>y', 'Note over A: safe; participant B as <br/>', 'Note over A: x<br/>y\nclick A callback'];
    for (const text of bad) expect(() => assertPassiveMermaid(`sequenceDiagram\n${text}`), text).toThrow('DIAGRAM_ACTIVE_CONTENT');
    expect(() => assertPassiveMermaid('sequenceDiagram\nNote over A: x<br/>y\n%%{init:{"securityLevel":"loose"}}%%')).toThrow('DIAGRAM_CONFIG_REJECTED');
    expect(() => assertPassiveMermaid('classDiagram\nclass A\nA : x<br/>y')).not.toThrow();
    for (const edge of ['<-->', '<==>', '<-.->', '<--', '<|--', '<|..']) expect(() => assertPassiveMermaid(`flowchart TB\nA ${edge} B`)).not.toThrow();
  });
  it('retains all original body lines and columns when sanitizing scalar title frontmatter', () => {
    const source = '\r\n---\r\n# comment\r\ntitle: \'Read: this\'\r\n\r\n---\r\nsequenceDiagram\r\nNote over A: first<br />second\r\nA->>B: invalid ?\r\n';
    const prepared = prepareMermaidRender(source);
    expect(prepared.source.split('\n').length).toBe(source.split('\n').length);
    expect(prepared.originalLines).toEqual(source.split('\n').map((_, i) => i + 1));
    expect(prepared.source.split('\n').slice(6)).toEqual(source.split('\n').slice(6)); expect(prepared.source).toContain('title: "Read: this"');
    expect(mermaidErrorMessage(new Error('Parse error on line 3: invalid ?'), prepared)).toContain('原图第 9 行');
    const comments = prepareMermaidRender('\n%% comment\nsequenceDiagram\n%% hidden\nA->>B: text<br>line\ninvalid ?');
    expect(mermaidErrorMessage(new Error('Parse error on line 3:'), comments)).toContain('原图第 6 行');
    for (const yaml of ['config:\n securityLevel: loose', 'title: one\ntitle: two', 'title: "<script>"']) expect(() => prepareMermaidRender(`---\n${yaml}\n---\nsequenceDiagram`)).toThrow('DIAGRAM_CONFIG_REJECTED');
  });
});

describe('M03-R standalone passive SVG namespaces', () => {
  it('emits one safe SVG2 href with correct precedence over xlink, including rejected/empty primary references', () => {
    for (const [attributes, expected] of [['href="#modern" xlink:href="#legacy"', '#modern'], ['xlink:href="#legacy" href="#modern"', '#modern'], ['xlink:href="#legacy"', '#legacy'], ['href="https://blocked.invalid/x" xlink:href="#legacy"', null], ['href="" xlink:href="#legacy"', null], ['href="#modern" xlink:href="#modern"', '#modern']]) {
      const output = new TextDecoder().decode(sanitizeSvg(encoder.encode(`<svg viewBox="0 0 200 100"><text><textPath ${attributes}>label</textPath></text></svg>`)).bytes);
      expect(output.match(/\bhref=/g)?.length ?? 0).toBe(expected ? 1 : 0);
      if (expected) expect(output).toContain(`href="${expected}"`);
      expect(output).not.toMatch(/xlink:|https:/);
    }
  });
  it('retains author root sizing selectors and attributes when SVG becomes an image', async () => {
    const source = '<style>.figure svg.chart{width:100%;height:auto}@media(max-width:800px){.figure svg{min-width:650px}}p::after{content:"svg"}</style><div class="figure"><svg id="chart" class="chart" viewBox="0 0 940 465" style="max-width:100%" aria-label="Network"><text x="1" y="2">labels</text></svg><img src="https://blocked.invalid/photo"></div>';
    const result = await parseHtmlBytes(encoder.encode(source).buffer, async () => { throw Error('RESOURCE_OUTSIDE_ROOT'); }, new AbortController().signal);
    expect(result.html).toContain('.figure img:where([data-qf-inline-svg]).chart');
    expect(result.html).toContain('min-width:650px'); expect(result.html).toContain('id="chart" class="chart"'); expect(result.html).toContain('data-qf-inline-svg=""'); expect(result.html).toContain('alt="Network"'); expect(result.html).toContain('style="max-width:100%"'); expect(result.html).toContain('content:"svg"');
  });
  it('emits valid standalone namespace and local SVG2 references while preserving drawing details', () => {
    const source = '<svg viewBox="0 0 940 465"><defs><marker id="arrow"><path d="M0 0L8 4L0 8Z"/></marker></defs><text x="5" y="6">中文 &amp; text</text><path d="M0 0L20 20" marker-end="url(#arrow)"/><text><textPath xlink:href="#route">route</textPath></text><script>evil()</script><image href="https://bad.invalid"/></svg>';
    const safe = new TextDecoder().decode(sanitizeSvg(encoder.encode(source)).bytes);
    expect(safe).toContain('xmlns="http://www.w3.org/2000/svg"'); expect(safe).toContain('viewBox="0 0 940 465"'); expect(safe).toContain('marker-end="url(#arrow)"'); expect(safe).toContain('href="#route"');
    expect(safe).not.toMatch(/xlink:|script|<image|https:/); expect(safe).toContain('中文 &amp; text');
  });
});
