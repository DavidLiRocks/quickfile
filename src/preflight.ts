import './preflight.css';
import { invoke } from '@tauri-apps/api/core';
import { FrameEngine, renderDot, renderDotWithWorker } from './renderers/diagrams/frame-engine';
import type { DiagramInput } from './renderers/diagrams/contracts';
import { probeHtml } from './renderers/html/frame-probe';
import type { RangeSource } from './renderers/pdf/range-transport';
import { nativeClient } from './native/client';
import { cleanSvg } from './renderers/diagrams/svg-policy';
import { probeDomStress } from './renderers/diagrams/preflight-stress';
import { probeDocumentLayout } from './renderers/diagrams/document-layout-probe';

const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = '<h1>QuickFile 渲染预检</h1><p>浏览器与 WKWebView 的结果分别记录。此入口仅用于 M0。</p><nav><button id="html">HTML 隔离</button><button id="pdf">PDF range</button><button id="diagrams">四类图表</button></nav><pre id="result" aria-live="polite">就绪</pre><section id="surface"></section>';
const surface = document.querySelector<HTMLElement>('#surface')!;
let engine: FrameEngine | undefined;
let displayedUrl:string | undefined;
let displayedImage:HTMLImageElement | undefined;
async function display(svg:string) {
  if(displayedUrl) URL.revokeObjectURL(displayedUrl);
  displayedImage?.remove();
  const image=new Image();image.alt='Cleaned offline diagram';
  displayedUrl=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));image.src=displayedUrl;displayedImage=image;surface.append(image);
  await image.decode();
  return {width:image.naturalWidth,height:image.naturalHeight};
}
const api = {
  diagram: async (input: DiagramInput) => {
    const result=await (input.engine === 'dot' ? renderDot(input.source) : (engine ??= new FrameEngine(surface)).render(input));
    return {...result,decodedImage:await display(result.svg)};
  },
  html: () => probeHtml(surface),
  cleanSvg,
  stress: () => probeDomStress(surface),
  documentLayout: () => probeDocumentLayout(surface),
  async dotHardTimeout() {
    const url=URL.createObjectURL(new Blob([`postMessage({type:'READY'});onmessage=()=>{while(true){}};`],{type:'text/javascript'}));
    const worker=new Worker(url);
    const started=performance.now();
    try {await renderDotWithWorker(worker,'digraph {}');return {outcome:'ACCEPTED'};}
    catch(error) {return {outcome:String(error),elapsedMs:performance.now()-started};}
    finally {worker.terminate();URL.revokeObjectURL(url);}
  },
  async cancelPdf() {
    const {probePdf}=await import('./renderers/pdf/probe');
    const controller=new AbortController(); let closed=0,readStarted=false;
    const pending=probePdf({size:10*1024*1024,read:(_offset,_length,signal)=>new Promise((_resolve,reject)=>{
      readStarted=true;signal.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true});
    }),close:async()=>{closed++;}},surface,controller.signal).then(()=> 'ACCEPTED',e=>e.name);
    controller.abort(); return {result:await pending,closed,readStarted};
  },
  async wasmPdf() {
    const { probePdf } = await import('./renderers/pdf/probe');
    const response = await fetch('/samples/bug_jpx.pdf');
    if(!response.ok) throw new Error('JPX_FIXTURE_MISSING');
    const bytes = await response.arrayBuffer();
    return probePdf({size:bytes.byteLength, read:async (offset,length)=>bytes.slice(offset,offset+length),close:async()=>{}},surface);
  },
  async pdf(name = 'range.pdf') {
    const { probePdf } = await import('./renderers/pdf/probe');
    let source: RangeSource;
    if ('__TAURI_INTERNALS__' in window) {
      const sample = (await invoke<Array<{ documentId: string; label: string }>>('preflight_samples')).find(s => s.label === name);
      if (!sample) throw new Error(`SAMPLE_NOT_REGISTERED:${name}`);
      const lease = await nativeClient.beginRead(sample.documentId, 1);
      source = { size: lease.sizeBytes, read: (offset, length, signal) => nativeClient.readRange(lease.readToken, offset, length, signal), close: () => nativeClient.endRead(lease.readToken) };
    } else {
      const url = `/samples/${name}`;
      const head = await fetch(url, { method: 'HEAD' });
      if (!head.ok) throw new Error('SAMPLE_MISSING');
      source = { size: Number(head.headers.get('content-length')), async read(offset, length, signal) {
        const response = await fetch(url, { headers: { Range: `bytes=${offset}-${offset+length-1}` }, signal });
        if (response.status !== 206) throw new Error('HTTP_RANGE_REQUIRED');
        return response.arrayBuffer();
      }, async close() {} };
    }
    return probePdf(source, surface);
  },
  dispose() { engine?.dispose(); engine = undefined; if(displayedUrl)URL.revokeObjectURL(displayedUrl);displayedUrl=undefined;displayedImage=undefined;surface.replaceChildren(); },
};
declare global { interface Window { preflight: typeof api } }
window.preflight = api;
for (const action of ['html', 'pdf', 'diagrams']) document.getElementById(action)!.addEventListener('click', async () => {
  const result = document.getElementById('result')!;
  result.textContent = '执行中…';
  try {
    if (action === 'diagrams') {
      const matrix = await import('../tests/fixtures/diagrams/matrix.json');
      const rows = [];
      for (const sample of matrix.default) rows.push({ id: sample.id, ...(await api.diagram(sample as DiagramInput)) });
      result.textContent = JSON.stringify(rows, null, 2);
    } else result.textContent = JSON.stringify(await api[action as 'html' | 'pdf'](), null, 2);
  } catch (error) { result.textContent = String(error); }
});
addEventListener('pagehide', () => api.dispose(), { once: true });
