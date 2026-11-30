import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import http from 'node:http';
const matrix=JSON.parse(await readFile('tests/fixtures/diagrams/matrix.json','utf8'));
describe('M0 native rendering on the embedded WKWebView driver',()=>{
  let server,canaryCount=0;
  before(async()=>{server=http.createServer((_req,res)=>{canaryCount++;res.end('unexpected request');});await new Promise(resolve=>server.listen(17391,'127.0.0.1',resolve));});
  after(async()=>{await new Promise(resolve=>server.close(resolve));});
  it('executes binary PDF range, opaque HTML and every diagram engine without command mocks',async()=>{
    await browser.waitUntil(()=>browser.execute(()=>!!window.preflight),{timeout:30000});
    const result={engine:'native macOS WKWebView (WDIO embedded)',userAgent:await browser.execute(()=>navigator.userAgent),pdf:await browser.executeAsync(done=>window.preflight.pdf().then(done,error=>done({error:String(error)}))),html:await browser.executeAsync(done=>window.preflight.html().then(done,error=>done({error:String(error)}))),diagrams:[]};
    result.cjk=await browser.executeAsync(done=>window.preflight.pdf('cjk.pdf').then(done,error=>done({error:String(error)})));
    result.wasm=await browser.executeAsync(done=>window.preflight.wasmPdf().then(done,error=>done({error:String(error)})));
    result.domStress=await browser.executeAsync(done=>window.preflight.stress().then(done,error=>done({error:String(error)})));
    result.documentLayout=await browser.executeAsync(done=>window.preflight.documentLayout().then(done,error=>done({error:String(error)})));
    result.hardTimeout=await browser.executeAsync(done=>window.preflight.dotHardTimeout().then(done,error=>done({error:String(error)})));
    result.canaryRequests=canaryCount;
    for(const sample of matrix) result.diagrams.push({id:sample.id,...await browser.executeAsync((input,done)=>window.preflight.diagram(input).then(done,error=>done({error:String(error)})),sample)});
    await mkdir('test-results',{recursive:true}); await writeFile('test-results/native-rendering.json',JSON.stringify(result,null,2));
    assert.equal(result.pdf.pages,200); assert.ok(result.pdf.darkPixels>50); assert.ok(result.pdf.requests>0);
    assert.ok(result.pdf.bytes<result.pdf.size/2);assert.equal(result.cjk.text,'日本語');assert.ok(result.wasm.darkPixels>50);assert.equal(result.canaryRequests,0);
    assert.equal(result.domStress.length,3);assert.equal(result.documentLayout.sourceComplete,true);assert.ok(result.documentLayout.anchorErrorPx<2);assert.match(result.hardTimeout.outcome,/DOT_HARD_TIMEOUT/);
    assert.equal(result.html.fontLoaded,true); assert.equal(result.html.parentBlocked,true); assert.equal(result.html.hasTauri,false); assert.equal(result.html.userScriptRan,false); assert.equal(result.html.invalidAccepted,0);
    for(const [i,sample] of matrix.entries()) { assert.equal(result.diagrams[i].model?.itemCount,sample.items,sample.id); assert.equal(result.diagrams[i].model?.edgeCount,sample.edges,sample.id);assert.ok(result.diagrams[i].decodedImage.width>0,sample.id); }
    await browser.execute(()=>window.preflight.dispose());
  });
});
