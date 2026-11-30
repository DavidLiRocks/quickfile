import { test, expect } from '@playwright/test';
import matrix from '../fixtures/diagrams/matrix.json' with { type: 'json' };

test.beforeEach(async ({ page }) => { await page.goto('/scripts/preflight.html'); await page.waitForFunction(() => !!window.preflight); });
test('T-04: locked engines render the full semantic matrix offline', async ({ page }, info) => {
  const external: string[] = [];
  page.on('request', req => { if (/^https?:/.test(req.url()) && !req.url().startsWith('http://127.0.0.1:1420/')) external.push(req.url()); });
  const results = [];
  for (const sample of matrix) {
    let result;
    try { result = await page.evaluate(s => window.preflight.diagram(s as Parameters<typeof window.preflight.diagram>[0]), sample); }
    catch (error) { expect.soft(String(error),sample.id).toBe('SUCCESS'); continue; }
    expect.soft(result.model.itemCount, sample.id).toBe(sample.items);
    expect.soft(result.model.edgeCount, sample.id).toBe(sample.edges);
    const text = await page.evaluate(svg => [...new DOMParser().parseFromString(svg,'image/svg+xml').querySelectorAll('text')].map(node=>node.textContent).join(' ').replace(/\s/g,''),result.svg);
    for (const label of sample.labels) expect.soft(text, `${sample.id}: ${label}`).toContain(label.replace(/\s/g,''));
    expect.soft(result.svgNodes, sample.id).toBeGreaterThan(1);
    expect.soft(result.decodedImage.width,sample.id).toBeGreaterThan(0);expect.soft(result.decodedImage.height,sample.id).toBeGreaterThan(0);
    expect.soft(result.svg).not.toMatch(/<(?:script|foreignObject|animate|image)\b|https?:\/\/(?!www\.w3\.org)/i);
    results.push({ id: sample.id, model: result.model, parseMs: result.parseMs, layoutMs: result.layoutMs, svgNodes: result.svgNodes });
  }
  expect(external).toEqual([]);
  await info.attach('matrix', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
  await page.evaluate(() => window.preflight.dispose());
  await expect(page.locator('iframe')).toHaveCount(0);
});
test('T-03: opaque HTML permits local CSS/font/image and authenticated navigation', async ({ page, request }, info) => {
  await request.get('http://127.0.0.1:17391/reset');
  const network: string[] = [];
  page.on('request', req => { if (req.url().includes(':17391')) network.push(req.url()); });
  const result = await page.evaluate(() => window.preflight.html());
  await info.attach('html', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  expect(result).toMatchObject({ parentBlocked: true, networkBlocked: true, popupBlocked: true, topNavigationBlocked: true, hasTauri: false, userScriptRan: false, fontLoaded: true, background: 'rgb(235, 242, 250)', invalidAccepted: 0 });
  expect((result.images as boolean[])[0]).toBe(true);
  expect(Math.abs(result.anchorTop as number)).toBeLessThan(2);
  expect(await (await request.get('http://127.0.0.1:17391/count')).json()).toEqual({count:0});
  await info.attach('blocked-browser-attempts', {body:JSON.stringify(network),contentType:'application/json'});
  await expect(page.locator('iframe')).toHaveCount(0);
});
test('T-02: real PDF worker reads bounded ranges and renders text', async ({ page }, info) => {
  const requests: string[] = [];
  page.on('request', req => { requests.push(req.url()); });
  const result = await page.evaluate(() => window.preflight.pdf());
  await info.attach('pdf', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  expect(result.pages).toBe(200); expect(result.text).toContain('Fast File range sample - page 1');
  expect(result.darkPixels).toBeGreaterThan(50); expect(result.requests).toBeGreaterThan(0);
  expect(result.bytes as number).toBeLessThan((result.size as number) / 2);
  expect(result.maxInflightBytes as number).toBeLessThanOrEqual(2 * 1024 * 1024);
  expect(requests.some(url => url.includes('pdf.worker'))).toBe(true);
  expect(requests.some(url => url.includes('/standard_fonts/'))).toBe(true);
});
test('T-02: CJK PDF fetches packed CMap locally', async ({ page }, info) => {
  const requests: string[] = [];
  page.on('request', req => requests.push(req.url()));
  const result = await page.evaluate(() => window.preflight.pdf('cjk.pdf'));
  await info.attach('cjk', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  expect(result.text).toContain('日本語');
  expect(requests.some(url => url.includes('/cmaps/'))).toBe(true);
});
test('T-02: JPX pixels require the shipped OpenJPEG WASM', async ({ page },info) => {
  const responsePromise=page.waitForResponse(r=>r.url().includes('/pdf/wasm/openjpeg.wasm'));
  const result = await page.evaluate(()=>window.preflight.wasmPdf());
  const response=await responsePromise;
  expect(response.ok()).toBe(true); expect(response.headers()['content-type']).toContain('application/wasm');
  expect(result.darkPixels).toBeGreaterThan(50);
  await info.attach('wasm',{body:JSON.stringify(result,null,2),contentType:'application/json'});
});
test('T-04: late replies cannot satisfy the next render after a watchdog', async ({page})=>{
  await page.route('**/runtime/diagram-runner.js',route=>route.fulfill({contentType:'text/javascript',body:`
    const token=window.name; parent.postMessage({token,type:'READY'},'*');
    addEventListener('message',event=>{ const {requestId}=event.data;
      setTimeout(()=>parent.postMessage({token,requestId,type:'RESULT',payload:{svg:'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text>'+ (requestId===1?'old':'new')+'</text></svg>'}},'*'),requestId===1?20000:10000);
    });` }));
  await page.clock.install();
  await page.evaluate(()=>{ (window as any).first = window.preflight.diagram({engine:'flow',source:'x'}).catch(e=>e.message); });
  await page.waitForFunction(()=>document.querySelectorAll('iframe').length===1);
  await page.clock.runFor(15010);
  await expect.poll(()=>page.evaluate(()=>(window as any).first)).toBe('DOM_LAYOUT_WATCHDOG');
  await page.evaluate(()=>{ (window as any).secondDone=false; (window as any).second=window.preflight.diagram({engine:'flow',source:'y'}).then(v=>{(window as any).secondDone=true;return v.svg;}); });
  await page.clock.runFor(5010);
  expect(await page.evaluate(()=>(window as any).secondDone)).toBe(false);
  await page.clock.runFor(5010);
  expect(await page.evaluate(()=>(window as any).second)).toContain('new');
});
test('T-04: layout rejects real oversized models and active grammar, then recovers', async ({page})=>{
  const cases = [
    {engine:'mermaid',source:`flowchart LR\n${Array.from({length:201},(_,i)=>`a${i}[Node]`).join('\n')}`},
    {engine:'mermaid',source:`stateDiagram-v2\nstate Group {\n${Array.from({length:200},(_,i)=>`S${i} --> S${i+1}`).join('\n')}\n}`},
    {engine:'flow',source:Array.from({length:201},(_,i)=>`a${i}=>operation: Node`).join('\n')},
    {engine:'sequence',source:Array.from({length:201},(_,i)=>`participant A${i}`).join('\n')},
    {engine:'dot',source:`digraph {${Array.from({length:201},(_,i)=>`a${i}`).join(';')}}`},
  ];
  for(const sample of cases) expect(await page.evaluate(async s=>{try{const v=await window.preflight.diagram(s as any);return `ACCEPTED ${JSON.stringify(v.model)}`;}catch(e){return String(e);}},sample),sample.source.slice(0,80)).toContain('DIAGRAM_MODEL_LIMIT');
  for(const sample of [
    {engine:'mermaid',source:'flowchart LR\n A-->B\n click A "http://127.0.0.1:17391/click"'},
    {engine:'mermaid',source:'flowchart LR\n A@{ img: "http://127.0.0.1:17391/image", label: "Reader" }'},
    {engine:'flow',source:'a=>operation: Go:>http://127.0.0.1:17391/go'},
    {engine:'dot',source:'digraph { a[image="http://127.0.0.1:17391/image"] }'},
  ]) expect(await page.evaluate(async s=>{try{await window.preflight.diagram(s as any);return 'ACCEPTED';}catch(e){return String(e);}},sample)).toContain('DIAGRAM_ACTIVE_CONTENT');
  expect((await page.evaluate(()=>window.preflight.diagram({engine:'flow',source:'a=>start: Ready\nb=>end: Done\na->b'}))).model.itemCount).toBe(2);
  expect((await page.evaluate(()=>window.preflight.diagram({engine:'mermaid',source:'---\ntitle: Trusted title\n---\nflowchart LR\n A-->B'}))).svg).toContain('Trusted title');
});
test('T-04: SVG policy retains readable labels and markers while removing active CSS', async ({page,request})=>{
  await request.get('http://127.0.0.1:17391/reset');
  const result=await page.evaluate(()=>window.preflight.cleanSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><style>@import url(http://127.0.0.1:17391/css);text{fill:green;filter:url(\\68 ttp://127.0.0.1:17391/filter);animation:blink 1s}</style><script>bad()</script><foreignObject>bad</foreignObject><animate/><image href="http://127.0.0.1:17391/image"/><defs><marker id="tip"><path d="M0 0L5 5"/></marker></defs><path d="M0 0L100 20" marker-end="url(#tip)" onload="bad()"/><text x="5" y="30">Readable label</text></svg>`));
  expect(result.svg).toContain('Readable label'); expect(result.svg).toContain('url(#tip)');
  expect(result.svg).not.toMatch(/17391|onload|<script|foreignObject|<animate|<image|animation/);
  const decoded=await page.evaluate(async svg=>{const url=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));try {const img=new Image();img.src=url;await img.decode();return img.naturalWidth;}finally{URL.revokeObjectURL(url);}},result.svg);
  expect(decoded).toBe(200);
  expect(await (await request.get('http://127.0.0.1:17391/count')).json()).toEqual({count:0});
  for(const [kind,svg] of [['bytes',`<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(2*1024*1024)}</svg>`],['nodes',`<svg xmlns="http://www.w3.org/2000/svg">${'<path/>'.repeat(10001)}</svg>`]]) expect(await page.evaluate(raw=>{try{window.preflight.cleanSvg(raw);return 'ACCEPTED';}catch(e){return String(e);}},svg),kind).toContain(kind==='bytes'?'SVG_BYTE_LIMIT':'SVG_NODE_LIMIT');
});
test('T-05: bounded DOM layouts record input delay without claiming hard cancellation',async({page},info)=>{
  const result=await page.evaluate(()=>window.preflight.stress());
  await info.attach('dom-stress',{body:JSON.stringify(result,null,2),contentType:'application/json'});
  expect(result).toHaveLength(3);
  for(const row of result) {expect(row.hardInterruptible).toBe(false);expect(row.svgNodes as number).toBeLessThanOrEqual(10000);expect(row.maxInputProbeGapMs as number).toBeLessThan(15000);}
  expect(await page.evaluate(()=>window.preflight.html())).toHaveProperty('invalidAccepted',0);
});
test('T-02/T-04: cancellation closes PDF leases; a stuck DOT worker is terminated at 3 s',async({page},info)=>{
  expect(await page.evaluate(()=>window.preflight.cancelPdf())).toEqual({result:'AbortError',closed:1,readStarted:true});
  const timeout=await page.evaluate(()=>window.preflight.dotHardTimeout());
  expect(timeout.outcome).toContain('DOT_HARD_TIMEOUT');expect(timeout.elapsedMs).toBeGreaterThanOrEqual(2990);expect(timeout.elapsedMs).toBeLessThan(6000);
  await info.attach('worker-hard-timeout',{body:JSON.stringify(timeout),contentType:'application/json'});
  expect((await page.evaluate(()=>window.preflight.diagram({engine:'dot',source:'digraph {a->b}'}))).model.edgeCount).toBe(1);
});
test('T-05: 5 MiB / 50000 source lines survive layout and delayed image reflow',async({page},info)=>{
  const result=await page.evaluate(()=>window.preflight.documentLayout());
  await info.attach('document-layout',{body:JSON.stringify(result,null,2),contentType:'application/json'});
  expect(result).toMatchObject({sourceBytes:5*1024*1024,sourceLines:50000,sourceComplete:true,sourceEnd:true,horizontalOverflow:true,verticalOverflow:true,imageWidth:1600,imageHeight:1200});
  expect(result.anchorErrorPx as number).toBeLessThan(2);expect(result.nodeCount as number).toBeLessThan(50000);
});
test('T-02/T-03/T-04: parent application CSP permits only the shipped renderer resources',async({page,context,browserName})=>{
  // Chromium's loopback test server requires Local Network Access permission for
  // opaque frames. The packaged Tauri custom protocol has no HTTP loopback server.
  if(browserName==='chromium') await context.grantPermissions(['local-network-access']);
  const csp="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' blob:; img-src 'self' blob: data:; font-src 'self' blob: data:; connect-src 'self' ipc: http://ipc.localhost; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'none'";
  await page.route('**/scripts/preflight.html',async route=>{const response=await route.fetch();await route.fulfill({response,headers:{...response.headers(),'content-security-policy':csp}});});
  await page.reload();await page.waitForFunction(()=>!!window.preflight);
  expect((await page.evaluate(()=>window.preflight.pdf())).pages).toBe(200);
  expect((await page.evaluate(()=>window.preflight.html())).fontLoaded).toBe(true);
  for(const sample of [{engine:'mermaid',source:'flowchart LR\n A-->B'},{engine:'dot',source:'digraph{a->b}'}]) expect((await page.evaluate(input=>window.preflight.diagram(input as any),sample)).decodedImage.width).toBeGreaterThan(0);
});
