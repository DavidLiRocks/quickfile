import { describe, expect, it } from 'vitest';
import { parseHtmlBytes } from '../../src/renderers/html/parser';
import { sanitizeSvg, decodePassiveData, validateFont, HtmlResources } from '../../src/renderers/html/resources';
import { rewriteCss } from '../../src/renderers/html/css';
import type { HtmlResourceBytes, ResourceLoader } from '../../src/renderers/html/model';
const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const signal = () => new AbortController().signal;
const noLoad: ResourceLoader = async () => { throw new Error('RESOURCE_MISSING'); };
const parse = (text: string, load = noLoad) => parseHtmlBytes(bytes(text), load, signal());
const resource = (id: string, text: string): HtmlResourceBytes => ({ resourceId: id, mime: 'text/css', role: 'style', bytes: bytes(text), sizeBytes: bytes(text).byteLength });

describe('non-executing HTML policy', () => {
  it('keeps MathML layout and labels without activating alternate content or foreign descendants', async () => {
    const source = '<h2>Area <math class="inline"><semantics><msup><mi>x</mi><mn>2</mn></msup>' +
      '<annotation encoding="application/x-tex">x^2</annotation></semantics></math></h2>' +
      '<math display="block" aria-label="matrix" data-qf-script="2" onclick="ignored()">' +
      '<mtable columnalign="right left"><mtr><mtd><mo stretchy="false">=</mo></mtd>' +
      '<mtd><mtext>值<span>ignored</span></mtext></mtd></mtr></mtable>' +
      '<mi href="other.html" xlink:href="#link" style="background:url(icon.png)">y</mi><template>ignored</template>' +
      '<annotation-xml encoding="text/html"><img src="icon.png"><script>ignored()</script></annotation-xml></math>';
    for (const allowScripts of [false, true]) {
      const result = await parseHtmlBytes(bytes(source), noLoad, signal(), { allowScripts, allowRemoteResources: true });
      expect(result.html).toContain('<math class="inline">');
      expect(result.html).toContain('<msup><mi>x</mi><mn>2</mn></msup>');
      expect(result.html).toContain('<math display="block" aria-label="matrix"><mtable columnalign="right left">');
      expect(result.html).toContain('<mo stretchy="false">=</mo>');
      expect(result.html).toContain('<mtext>值</mtext>');
      expect(result.html).toContain('<mi>y</mi>');
      expect(result.html).not.toMatch(/annotation|ignored|icon\.png|data-qf-script|onclick|href=/);
      expect(result.outline[0].label).toBe('Area x2');
      expect(result.localScripts).toBeUndefined();
      expect(result.hasEventHandlers).toBeUndefined();
      expect(result.diagnostics).toEqual([]);
    }
  });
  it('opts empty local application shells into a separate origin without executing or loading their assets in the worker', async () => {
    const source = '<head><link rel="stylesheet" href="./assets/app.css"><script defer src="./assets/a.js"></script><script type="module" src="./assets/b.js"></script></head><body><div id="root"></div></body>';
    const result = await parseHtmlBytes(bytes(source), noLoad, signal(), { allowLocalScripts: true });
    expect(result.localScripts).toEqual([{ reference: './assets/a.js', module: false, defer: true }, { reference: './assets/b.js', module: true }]);
    expect(result.html).not.toContain('<script'); expect(result.html).toContain('href="./assets/app.css"');
    expect(result.resourceBytes).toBe(0);
    expect((await parse(source)).localScripts).toBeUndefined();
    for (const markup of ['<p>Static body</p>' + source, '<math><mspace width="1em"/></math>' + source, '<progress></progress>' + source,
      source.replace('./assets/a.js', 'https://evil.test/app.js'), source.replace('src="./assets/a.js"', '')]) {
      expect((await parseHtmlBytes(bytes(markup), noLoad, signal(), { allowLocalScripts: true })).localScripts).toBeUndefined();
    }
  });
  it('preserves a large inline script separately from the sanitized page', async () => {
    const script = `const data = "${'A'.repeat(6 * 1024 * 1024)}"; document.querySelector("main").textContent = data.length;`;
    const source = bytes(`<main></main><script>${script}</script>`);
    const result = await parseHtmlBytes(source, noLoad, signal(), { allowScripts: true });
    expect(result.inlineScripts).toEqual([script]);
    expect(result.html).not.toContain('const data');
    expect(result.localScripts?.[0].reference).toBe('__qf_inline_0.js');
  });
  it('extracts authorized classic and module scripts as separate sources at their document positions', async () => {
    const source = '<head><script async defer>window.steps = ["中文"];</script><script defer src="assets/next.js"></script></head>'
      + '<body><h1>Report</h1><script type="application/javascript">window.steps.push("body");</script>'
      + '<p>Results</p><script type="module">window.steps.push("module");</script>'
      + '<script async type="module" src="assets/module.js"></script><script nomodule src="assets/fallback.js"></script></body>';
    const options = { allowLocalScripts: true, allowScripts: true };
    const result = await parseHtmlBytes(bytes(source), noLoad, signal(), options);
    expect(result.localScripts).toEqual([
      { reference: '__qf_inline_0.js', module: false },
      { reference: 'assets/next.js', module: false, defer: true },
      { reference: '__qf_inline_1.js', module: false },
      { reference: '__qf_inline_2.js', module: true },
      { reference: 'assets/module.js', module: true, async: true },
      { reference: 'assets/fallback.js', module: false, noModule: true },
    ]);
    expect(result.inlineScripts).toEqual(['window.steps = ["中文"];', 'window.steps.push("body");', 'window.steps.push("module");']);
    expect(result.html).toMatch(/<head><template data-qf-script="0"><\/template><template data-qf-script="1"><\/template><\/head>/);
    expect(result.html).toMatch(/Report<\/h1><template data-qf-script="2"><\/template><p[^>]*>Results<\/p><template data-qf-script="3">/);
    expect(result.html).not.toMatch(/<script|window\.steps/);
    const staticResult = await parseHtmlBytes(bytes(source), noLoad, signal(), { allowLocalScripts: true });
    expect(staticResult.localScripts).toBeUndefined(); expect(staticResult.inlineScripts).toBeUndefined();
    expect(staticResult.html).not.toMatch(/data-qf-script|<script|window\.steps/);
    expect(staticResult.html).toContain('Report');
  });
  it('isolates named JSON from executable scripts and keeps it out of static previews', async () => {
    const json = JSON.stringify({ rows: ['A'.repeat(100_000), '中文 & <text>'] });
    const source = '<head><script id="dataset" type=" Application/JSON " onload="ignored()">' + json + '</script></head>'
      + '<h1 id="title">Report</h1><h2 data-qf-heading-title>Other</h2>'
      + '<template data-qf-json="0"></template><script type="application/json" id="remote" src="https://example.org/a.json"></script>'
      + '<script type="application/json" id="local" src="data.json"></script>'
      + '<script type="application/json" id="' + 'a'.repeat(8193) + '">ignored</script>'
      + '<script>render()</script>';
    const result = await parseHtmlBytes(bytes(source), noLoad, signal(), { allowScripts: true, allowRemoteResources: true });
    expect(result.jsonBlocks).toEqual([{ id: 'dataset', text: json }]);
    expect(result.html).not.toContain(json);
    expect(result.html).not.toMatch(/ignored|<script|example\.org|data\.json/);
    expect(result.html.match(/data-qf-json=/g)).toHaveLength(1);
    expect(result.html.match(/data-qf-heading-title=/g)).toHaveLength(1);
    expect(result.inlineScripts).toEqual(['render()']);
    expect(result.localScripts).toEqual([{ reference: '__qf_inline_0.js', module: false }]);
    expect(result.hasRemoteResources).toBeUndefined();
    expect(result.hasEventHandlers).toBeUndefined();
    const offline = await parseHtmlBytes(bytes(source), noLoad, signal(), { allowLocalScripts: true });
    expect(offline.jsonBlocks).toBeUndefined();
    expect(offline.html).not.toMatch(/data-qf-json|data-qf-heading-title|dataset|render\(\)/);
  });
  it('retains DOM cleanup and excludes non-JavaScript, forbidden sources and scripts in discarded subtrees', async () => {
    const source = '<body onload="ignored()"><p data-qf-script="0" onclick="ignored()">Report</p>'
      + '<a href="javascript:ignored()">Link</a><button disabled onclick="ignored()">Button</button>'
      + '<script type="application/json">{"data":1}</script><script type="importmap">{}</script>'
      + '<script src="https://blocked.invalid/script.js">ignored()</script><script src="">ignored()</script>'
      + '<script src="javascript:ignored()">ignored()</script><template><script>ignored()</script></template>'
      + '<object><script>ignored()</script></object><svg><script>ignored()</script></svg>'
      + '<script onload="ignored()">window.result = "ok";</script></body>';
    const result = await parseHtmlBytes(bytes(source), noLoad, signal(), { allowScripts: true });
    expect(result.inlineScripts).toEqual(['window.result = "ok";']);
    expect(result.localScripts).toEqual([{ reference: '__qf_inline_0.js', module: false }]);
    expect(result.html.match(/data-qf-script=/g)).toHaveLength(1);
    expect(result.html.match(/<template\b/g)).toHaveLength(1);
    expect(result.html).not.toMatch(/\son(?:load|click)=|javascript:|<script/);
    expect(result.hasEventHandlers).toBe(true);
    expect(result.html).toMatch(/data-qf-html-events="[^"]*onclick/);
    expect(result.html).not.toMatch(/<object|importmap|blocked\.invalid/);
    expect(result.html).toContain('disabled');
  });
  it('preserves live SVG geometry and layout in interactive reports with only passive author shapes', async () => {
    const source = '<style>.plot svg{width:100%}</style><div class="plot">' +
      '<svg id="chart" class="bars" role="img" aria-label="Orders" viewBox="0 0 50 50" style="height:auto" onload="bad()">' +
      '<foreignObject><input></foreignObject><script>bad()</script><image href="https://example.org/x"/>' +
      '<rect width="20" onclick="bad()" data-qf-script="3" fill="url(#gradient)"/></svg></div><script>draw()</script>';
    const live = await parseHtmlBytes(bytes(source), noLoad, signal(), { allowScripts: true });
    expect(live.html).toContain('.plot svg{width:100%}');
    expect(live.html).toContain('<svg id="chart"');
    expect(live.html).toContain('viewBox="0 0 50 50"');
    expect(live.html).toContain('aria-label="Orders"');
    expect(live.html).toContain('<rect width="20" fill="url(#gradient)">');
    expect(live.html).not.toMatch(/bad\(|foreignObject|<image|<input|data-qf-script="3"|<script/);
    expect(live.inlineScripts).toEqual(['draw()']);
    const offline = await parse(source);
    expect(offline.html).toContain('img:where([data-qf-inline-svg])');
    expect(offline.html).not.toContain('<svg');
  });
  it('allows HTTPS assets only for interactive desktop pages without using local resource authority', async () => {
    const source = '<link rel="stylesheet" href="//cdn.example.org/theme.css" media="screen">' +
      '<style>@import "https://cdn.example.org/colors.css" print; .card{background:url(//cdn.example.org/bg.png)}</style>' +
      '<img src="https://cdn.example.org/photo.png"><img src="http://insecure.invalid/bad.png">' +
      '<script src="https://cdn.example.org/charts.js" integrity="sha384-test" crossorigin></script>' +
      '<script src="https://user:pw@bad.invalid/x"></script><script src="file:///bad.js"></script>';
    let reads = 0;
    const result = await parseHtmlBytes(bytes(source), async () => { reads++; throw new Error('NO_READ'); },
      signal(), { allowScripts: true, allowRemoteResources: true });
    expect(reads).toBe(0);
    expect(result.hasRemoteResources).toBe(true);
    expect(result.localScripts).toEqual([{ reference: 'https://cdn.example.org/charts.js', module: false, integrity: 'sha384-test', anonymous: true }]);
    expect(result.html).toContain('data-qf-stylesheet="https://cdn.example.org/theme.css" media="screen"');
    expect(result.html).toContain('https://cdn.example.org/colors.css');
    expect(result.html).toContain('https://cdn.example.org/bg.png');
    expect(result.html).toContain('data-qf-src="https://cdn.example.org/photo.png"');
    expect(result.html).not.toMatch(/insecure|bad\.invalid|file:|\s(?:href|src)="https:/);
    for (const options of [{ allowScripts: true }, { allowRemoteResources: true }, { allowLocalScripts: true }]) {
      const offline = await parseHtmlBytes(bytes(source), noLoad, signal(), options);
      expect(offline.hasRemoteResources).toBeUndefined();
      expect(offline.localScripts).toBeUndefined();
      expect(offline.html).not.toContain('cdn.example.org');
    }
  });
  it('keeps text templates and sanitized dialogs only for scripted reports, without accepting bridge markers', async () => {
    const source = '<main data-slide="2" data-qf-anchor="spoof"><h1>Page</h1>'
      + '<template class="notes" data-qf-script="0" shadowrootmode="open">Line 1\nA &amp; B</template>'
      + '<template><img src="bad.png" onerror="bad()"><script>bad()</script></template></main>'
      + '<aside hidden><h2 id="note-title"></h2></aside>'
      + '<dialog id="detail"><h2>Detail</h2><iframe src="bad.html"></iframe><button data-title="Info" data-qf-html-events="spoof">Close</button></dialog>'
      + '<script>show()</script>';
    const result = await parseHtmlBytes(bytes(source), noLoad, signal(), { allowScripts: true });
    expect(result.html).toContain('<template class="notes">Line 1\nA &amp; B</template>');
    expect(result.html).toContain('<dialog id="detail"');
    expect(result.html).toContain('data-slide="2"');
    expect(result.html).toContain('data-title="Info"');
    expect(result.html).not.toMatch(/spoof|bad|shadowrootmode|<iframe/);
    expect(result.html.match(/data-qf-script=/g)).toHaveLength(1);
    expect(result.inlineScripts).toEqual(['show()']);
    expect(result.outline.map(item => item.label)).toEqual(['Page']);
    expect(result.outline[0].children).toEqual([]);
    expect((await parse(source)).html).not.toMatch(/<template|<dialog|data-slide|data-title|Line 1/);
  });
  it('preserves bounded handler-only reports through inert markers only for interactive rendering', async () => {
    const html = '<button onclick="this.textContent = &quot;Clicked&quot;" data-qf-html-events="spoof">Click</button>'
      + '<input oninput="document.title = this.value">';
    const interactive = await parseHtmlBytes(bytes(html), noLoad, signal(), { allowScripts: true });
    expect(interactive.hasEventHandlers).toBe(true);
    expect(interactive.localScripts).toBeUndefined();
    expect(interactive.html).toContain('data-qf-html-events=');
    expect(interactive.html).not.toMatch(/spoof| disabled=| onclick=| oninput=/);
    const staticResult = await parse(html);
    expect(staticResult.hasEventHandlers).toBeUndefined();
    expect(staticResult.html).not.toMatch(/data-qf-html-events|onclick|oninput/);
    expect(staticResult.html).toContain('disabled');
  });
  it('makes report controls interactive only when the preview is authorized and contains a runnable script', async () => {
    const form = '<form action="submit"><button id="update">Update</button>'
      + '<button id="locked" disabled>Locked</button><input id="file" type="file"></form>';
    const script = '<script>document.querySelector("#update").addEventListener("click", () => { document.body.dataset.clicked = "yes"; });</script>';
    const result = await parseHtmlBytes(bytes(form + script), noLoad, signal(), { allowScripts: true });
    expect(result.html).toMatch(/<button id="update"[^>]*>Update<\/button>/);
    expect(result.html).not.toMatch(/<button id="update"[^>]*(?:disabled|tabindex)/);
    expect(result.html).toMatch(/<button id="locked"[^>]* disabled=""/);
    expect(result.html).toMatch(/<input id="file"[^>]* disabled=""/);
    expect(result.html).not.toMatch(/<form| action=/);
    const staticResult = await parse(form + script);
    const noScript = await parseHtmlBytes(bytes(form), noLoad, signal(), { allowScripts: true });
    for (const preview of [staticResult, noScript]) {
      expect(preview.html).toMatch(/<button id="update"[^>]* disabled="" tabindex="-1"/);
    }
  });
  it('bounds actual text flow before DOM, aggregating inline spans and preserving ordinary byte capacity', async () => {
    await expect(parse('<p>'+'x'.repeat(8192)+'</p>')).resolves.toBeDefined();
    await expect(parse('<p>'+'x'.repeat(8193)+'</p>')).rejects.toThrow('HTML_LAYOUT_LIMIT');
    await expect(parse('<p>'+Array.from({length:9},()=>'<span>'+'x'.repeat(1024)+'</span>').join('')+'</p>')).rejects.toThrow('HTML_LAYOUT_LIMIT');
    await expect(parse('<p>'+'x '.repeat(32768)+'</p>')).resolves.toBeDefined();
    await expect(parse('<p>'+'x '.repeat(32769)+'</p>')).rejects.toThrow('HTML_LAYOUT_LIMIT');
    await expect(parse('<pre style="white-space:pre-wrap">'+'x'.repeat(8193)+'</pre>')).rejects.toThrow('HTML_LAYOUT_LIMIT');
    // The 5 MiB fixture accepts bounded paragraphs. A large discarded
    // script or CSS comment is not counted as visible text shaping.
    const opening='<h1>Safe HTML capacity</h1>', paragraph='<p>'+'bounded text '.repeat(250)+'</p>';
    const count=Math.floor((5*1024*1024-opening.length)/paragraph.length);
    const tail=5*1024*1024-opening.length-count*paragraph.length;
    const source=opening+paragraph.repeat(count)+' '.repeat(tail);
    expect(bytes(source).byteLength).toBe(5*1024*1024);
    await expect(parse(source)).resolves.toBeDefined();
    await expect(parse('<script>'+'x'.repeat(100000)+'</script><p>Readable</p>')).resolves.toBeDefined();
    await expect(parse('<style>/*'+'x'.repeat(100000)+'*/</style><p>Readable</p>')).resolves.toBeDefined();
  });
  it('honors soft word breaks without resetting the cumulative inline budget', async () => {
    const bounded = '<p>' + Array(10).fill('x'.repeat(1024)).join('<wbr>') + '</p>';
    const result = await parse(bounded);
    expect(result.html.match(/<wbr>/g)).toHaveLength(9);
    await expect(parse('<p>' + 'x'.repeat(8192) + '<wbr>' + 'x'.repeat(8192) + '</p>')).resolves.toBeDefined();
    await expect(parse('<p>x<wbr>' + 'x'.repeat(8193) + '</p>')).rejects.toThrow('HTML_LAYOUT_LIMIT');
    await expect(parse('<p>' + Array(8).fill('x'.repeat(8192)).join('<wbr>') + '</p>')).resolves.toBeDefined();
    await expect(parse('<p>' + Array(8).fill('x'.repeat(8192)).join('<wbr>') + '<wbr>x</p>')).rejects.toThrow('HTML_LAYOUT_LIMIT');
  });
  it('strips active elements, navigation, arbitrary data attributes and URL loading surfaces', async () => {
    const result = await parse(`<head><base href="https://bad.invalid"><meta http-equiv="refresh" content="0;url=https://bad.invalid"><meta http-equiv="Content-Security-Policy" content="default-src *"></head>
      <body onload="evil()"><script>evil()</script><iframe src="https://bad.invalid"></iframe><object data="a"></object><embed src="a"><form action="a"><button formaction="b">OK</button></form>
      <div data-qf-anchor="spoof" nonce="known" background="https://bad.invalid" style="color:red;background:url(https://bad.invalid/a)">正文</div>
      <img srcset="a 1x,b 2x" src="https://bad.invalid/image" onerror="evil()"><a href="javascript:evil()" ping="https://bad.invalid">link</a>`);
    expect(result.html).not.toMatch(/<script|onload|onerror|<meta|<base|<iframe|<object|<embed|action=|formaction|srcset|background=|ping=|nonce=|spoof|javascript:|https:/);
    expect(result.html).toContain('disabled'); expect(result.html).toContain('color:red'); expect(result.html).toContain('正文');
    expect(result.diagnostics).toContain('RESOURCE_REMOTE');
  });
  it('keeps author IDs, builds skipped-level trees and maps duplicate fragments to the first unique internal anchor', async () => {
    const result = await parse('<h1 id="same">A</h1><h3 id="same">A</h3><h2>B</h2><h6>C</h6><a href="#same">go</a><a href="#absent">missing</a>');
    expect(result.outline).toHaveLength(1); expect(result.outline[0].children.map(i => i.level)).toEqual([3, 2]);
    expect(result.outline[0].children[1].children[0].level).toBe(6);
    expect(new Set(result.anchors).size).toBe(result.anchors.length);
    expect(result.html.match(/id="same"/g)).toHaveLength(2);
    expect(result.links.find(l => l.id === 'qf-l-1')?.anchorId).toBe(result.outline[0].id);
    expect(result.links.find(l => l.id === 'qf-l-2')?.missing).toBe(true);
  });
  it('promotes sections only for a confirmed document title, keeping the original fragment target', async () => {
    const result = await parse('<title>Book &amp; Guide</title><h1 id="book">Book  &amp; <em>Guide</em></h1>' +
      '<h3>A</h3><h5>Detail</h5><h2>B</h2><a href="#book">Top</a>');
    expect(result.outline.map(item => item.label)).toEqual(['A', 'B']);
    expect(result.outline[0].children[0].label).toBe('Detail');
    expect(result.links[0].anchorId).toBe(result.anchors[0]);
    expect(result.html).toContain(`<h1 id="book" data-qf-anchor="${result.anchors[0]}"`);
    expect(result.html).toContain('data-qf-heading="title"');
    expect(result.html.match(/data-qf-heading=""/g)).toHaveLength(3);
    expect((await parse('<title>Book</title><h1>Book</h1>')).outline).toEqual([]);
  });
  it('keeps uncertain or competing headings in the outline', async () => {
    for (const markup of [
      '<h1>Book</h1><h2>A</h2>', '<title>Other</title><h1>Book</h1><h2>A</h2>',
      '<title>Book</title><h1>Book</h1><h1>Another</h1>', '<title>Book</title><h2>Book</h2>',
      '<title>Book</title><title>Other</title><h1>Book</h1>',
    ]) expect((await parse(markup)).outline[0].label).toBe('Book');
  });
  it('keeps no-heading block anchors and does not render Mermaid code', async () => {
    const result = await parse('<p>普通正文</p><pre class="mermaid">graph TD; A-->B</pre>');
    expect(result.outline).toEqual([]); expect(result.anchors.length).toBe(2); expect(result.html).toContain('graph TD; A--&gt;B');
  });
  it('rejects invalid UTF8, line/node/depth/file limits before presentation', async () => {
    await expect(parseHtmlBytes(new Uint8Array([0xff]).buffer, noLoad, signal())).rejects.toThrow('INVALID_UTF8');
    await expect(parse('\n'.repeat(50_000))).rejects.toThrow('LINE_LIMIT');
    await expect(parse('<br>'.repeat(50_000))).rejects.toThrow('NODE_LIMIT');
    await expect(parse('<div>'.repeat(260))).rejects.toThrow('HTML_DEPTH');
    await expect(parseHtmlBytes(new ArrayBuffer(200 * 1024 * 1024 + 1), noLoad, signal())).rejects.toThrow('FILE_TOO_LARGE');
  });
  it('retains literal closing-style text safely after serialization', async () => {
    const result = await parse('<style>p::before{content:"\\3c /style>"}</style><p>text</p>');
    expect(result.html).not.toContain('content:"</style>');
  });
});

describe('structured CSS dependency graph', () => {
  it('resolves every relative dependency against its actual stylesheet resourceId and removes cycles', async () => {
    const seen: Array<[string, string | null]> = [];
    const result = await parse('<link rel="stylesheet" href="styles/root.css"><p>body</p>', async (ref, base) => {
      seen.push([ref, base]);
      if (ref === 'styles/root.css') return resource('root', '@import "sub/child.css" screen; p{color:red}');
      if (ref === 'sub/child.css' && base === 'root') return resource('child', '@import "../root.css";p{background:url(../../picture.png)}');
      if (ref === '../root.css' && base === 'child') return resource('root', '@import "sub/child.css" screen; p{color:red}');
      throw new Error('RESOURCE_MISSING');
    });
    expect(seen).toContainEqual(['../../picture.png', 'child']);
    expect(result.diagnostics).toContain('CSS_IMPORT_CYCLE');
    expect(result.html).toContain('@media screen'); expect(result.html).toContain('color:red'); expect(result.html).not.toContain('@import');
  });
  it('caps imports at depth 8 and rejects unknown syntax and string-based image functions', async () => {
    let loads = 0;
    const result = await parse('<style>@import "a.css";p{background:image-set("https://bad.invalid/a" 1x);color:blue} @namespace svg url(https://bad.invalid/n);</style>', async () => {
      loads++; return resource(`r${loads}`, '@import "next.css";');
    });
    expect(loads).toBe(8); expect(result.diagnostics).toContain('CSS_IMPORT_DEPTH');
    expect(result.html).not.toContain('https:'); expect(result.html).toContain('color:blue');
  });
  it('rewrites escaped URL syntax and never calls the service for remote/data-invalid candidates', async () => {
    let called = 0; const r = new HtmlResources(async () => { called++; throw new Error('RESOURCE_MISSING'); }, signal(), 1);
    const result = await rewriteCss('p{background:u\\72l("https://bad.invalid/x");color:green}', r);
    expect(result).not.toContain('https:'); expect(called).toBe(0);
    expect([...r.resourceDiagnostics.values()]).toContainEqual(expect.objectContaining({ code: 'RESOURCE_REMOTE', reference: 'https://bad.invalid/x' }));
  });
});

describe('passive byte and decoded-node policy', () => {
  it('requires matching image/font MIME and signatures, not only a data prefix', () => {
    expect(() => decodePassiveData('data:image/png;base64,PHNjcmlwdD4=')).toThrow();
    expect(() => decodePassiveData('data:font/ttf;base64,PHNjcmlwdD4=')).not.toThrow(); // Header is checked separately before use.
    expect(() => validateFont('font/ttf', new Uint8Array([60, 115, 99, 114, 105, 112, 116, 62]))).toThrow('RESOURCE_TYPE');
    expect(() => decodePassiveData('data:text/html;base64,PHNjcmlwdD4=')).toThrow('RESOURCE_TYPE');
  });
  it('sanitizes SVG before decoding and accounts removed input nodes and repeated instances', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>x</script><foreignObject>x</foreignObject><image href="https://bad.invalid"/><use href="#loop"/><rect onload="x" style="fill:url(https://bad.invalid)" width="20" height="20"/></svg>';
    const safe = sanitizeSvg(new Uint8Array(bytes(svg))); const text = new TextDecoder().decode(safe.bytes);
    expect(text).toContain('<rect'); expect(text).not.toMatch(/script|foreignObject|<image|<use|https:|onload|style=/);
    const r = new HtmlResources(noLoad, signal(), 49_999);
    expect(await r.passive(`data:image/svg+xml,${encodeURIComponent(svg)}`, null)).toBe('');
    expect(r.diagnostics.has('RESOURCE_BUDGET')).toBe(true);
  });
  it('applies 20MiB per item and 100MiB unique document budgets', async () => {
    const size = 20 * 1024 * 1024; let sequence = 0;
    const r = new HtmlResources(async ref => { sequence++; return { resourceId: ref, mime: 'text/css', role: 'style', bytes: new ArrayBuffer(size), sizeBytes: size }; }, signal(), 0);
    for (let i = 0; i < 5; i++) await r.get(`${i}.css`, null);
    await r.get('0.css', null); expect(sequence).toBe(5);
    await expect(r.get('six.css', null)).rejects.toThrow('RESOURCE_BUDGET');
  });
});

describe('fallback expansion boundaries', () => {
  it('bounds repeated data srcdoc expansion and recursive CSS work separately from unique native bytes', async () => {
    const r = new HtmlResources(noLoad, signal(), 0);
    r.reserveInline(Math.ceil(100 * 1024 * 1024 * 4 / 3));
    expect(() => r.reserveInline(8192)).toThrow('RESOURCE_INLINE_BUDGET');
    r.reserveCss(100 * 1024 * 1024);
    expect(() => r.reserveCss(1)).toThrow('CSS_EXPANSION_BUDGET');
  });
  it('counts hostile SVG subtrees even when the subtree will be removed', () => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject>${'<span>x</span>'.repeat(25_000)}</foreignObject></svg>`;
    expect(() => sanitizeSvg(new TextEncoder().encode(source))).toThrow('RESOURCE_BUDGET');
  });
  it('shares canonical bytes across resource aliases without double counting unique budgets', async () => {
    const r = new HtmlResources(async () => resource('canonical', 'p{color:red}'), signal(), 0);
    const first = await r.get('a.css', null), alias = await r.get('sub/../a.css', null);
    expect(alias).toBe(first); expect(r.bytes).toBe(first.sizeBytes);
  });
});

describe('review regressions: media and concrete resource diagnostics', () => {
  it('preserves validated media on both inline and rewritten external stylesheets', async () => {
    for (const media of ['print', 'screen', 'screen and (min-width:600px)']) {
      const inline = await parse(`<style media="${media}">p{display:none}</style><p>body</p>`);
      const external = await parse(`<link rel="stylesheet" href="print.css" media="${media}"><p>body</p>`, async () => resource('print', 'p{display:none}'));
      for (const parsed of [inline, external]) expect(parsed.html).toContain(`<style media="${media}">p{display:none}</style>`);
    }
  });
  it('keeps an invalid media condition disabled instead of applying its stylesheet unconditionally', async () => {
    const result = await parse('<style media="print; body{display:none}">p{display:none}</style><p>body</p>');
    expect(result.html).toContain('<style media="not all">');
    expect(result.resourceDiagnostics).toContainEqual(expect.objectContaining({ code: 'CSS_MEDIA_INVALID', reason: expect.stringContaining('已禁用') }));
  });
  it('retains each filtered remote reference with an explicit reason instead of collapsing identical codes', async () => {
    const result = await parse('<style>@import "https://filtered.invalid/theme.css";p{background:url(https://filtered.invalid/background.png)}</style><img src="https://filtered.invalid/a.png"><img src="https://filtered.invalid/b.png">');
    for (const name of ['theme.css', 'background.png', 'a.png', 'b.png']) expect(result.resourceDiagnostics).toContainEqual({
      code: 'RESOURCE_REMOTE', reference: `https://filtered.invalid/${name}`, baseResourceId: null, reason: '远程资源不会自动联网加载',
    });
  });
  it('retains CSS-relative failures with their origin resource ID and redacts inline data bodies', async () => {
    const result = await parse('<link rel="stylesheet" href="styles/font.css"><img src="data:image/png;base64,PHNjcmlwdD4=">', async ref => {
      if (ref === 'styles/font.css') return resource('origin-css-id', '@font-face{font-family:fixture;src:url(../missing.woff2)}');
      throw new Error('RESOURCE_MISSING');
    });
    expect(result.resourceDiagnostics).toContainEqual({ code: 'RESOURCE_MISSING', reference: '../missing.woff2', baseResourceId: 'origin-css-id', reason: '找不到本地资源' });
    expect(result.resourceDiagnostics).toContainEqual(expect.objectContaining({ reference: '嵌入资源' }));
    expect(JSON.stringify(result.resourceDiagnostics)).not.toContain('PHNjcmlwdD4=');
  });
});
