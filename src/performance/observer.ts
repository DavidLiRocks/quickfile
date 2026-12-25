import { invoke } from '@tauri-apps/api/core';
import type { AppController } from '../app/controller';
import type { PerformanceObservation } from '../performance-observation';
import type { ProductRendererObserver } from '../app/product-renderers';
import { isSourceOnly, type DocumentEntry } from '../domain/document';
const cancelled=Symbol('observation-cancelled');
const cancellable=<T>(promise:Promise<T>,signal:AbortSignal)=>new Promise<T|typeof cancelled>((resolve,reject)=>{
  let done=false;
  const finish=(value:T|typeof cancelled)=>{if(done)return;done=true;signal.removeEventListener('abort',abort);resolve(value);};
  const abort=()=>finish(cancelled);
  void promise.then(finish,error=>{if(!done){done=true;signal.removeEventListener('abort',abort);reject(error);}});
  if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
});
const frame=(signal:AbortSignal)=>new Promise<boolean>(resolve=>{
  let done=false,raf:number|undefined;
  const finish=(value:boolean)=>{if(done)return;done=true;document.removeEventListener('visibilitychange',schedule);signal.removeEventListener('abort',abort);if(raf!==undefined)cancelAnimationFrame(raf);resolve(value);};
  const abort=()=>finish(false);
  const schedule=()=>{
    if(signal.aborted){finish(false);return;}
    if(document.visibilityState!=='visible'){document.addEventListener('visibilitychange',schedule);return;}
    document.removeEventListener('visibilitychange',schedule);
    if(raf===undefined)raf=requestAnimationFrame(()=>{raf=undefined;if(document.visibilityState==='visible')finish(!signal.aborted);else schedule();});
  };
  signal.addEventListener('abort',abort,{once:true});schedule();
});
const visible = (node: Element) => {
  const r = node.getBoundingClientRect(), style = getComputedStyle(node);
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
    && style.visibility === 'visible' && style.display !== 'none';
};
const digest = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');
/** Opt-in observation only. Hashing, two visible frames and IPC remain in every
 * receipt; this observer provides no action, input or document registration API. */
export function createPerformanceObserver(app: () => AppController): { events: PerformanceObservation; renderer: ProductRendererObserver } {
  let disposed=false,bodyRun:AbortController|undefined;
  const lifetime=new AbortController(),diagramRuns=new Map<string,AbortController>();
  const send = (event: string, data: unknown) => {
    if(disposed)return;
    void invoke('record_performance_observation', { observation: { event, data } })
      .catch(error => console.error('Performance observation unavailable', error));
  };
  const root = () => app().editing?.workspace.previewRoot ?? app().shell.rendererRoot;
  let lastBody: string | null = null;
  let interval: ReturnType<typeof setInterval> | undefined;
  const common = () => ({ jsClock: 'WK-performance', jsNow: performance.now(), visible: document.visibilityState === 'visible', focused: document.hasFocus(),
    viewport: { width: innerWidth, height: innerHeight }, documentRows: document.querySelectorAll('[data-document-id]').length });
  const version = (entry: DocumentEntry) => app().editing?.session.buffers.has(entry.id)
    ? app().editing!.session.buffers.get(entry.id).baseVersion
    : (app() as unknown as { host: { pdfDiskRevision(): string | null } }).host.pdfDiskRevision();
  const capture=(entry:DocumentEntry,generation:number)=>{
    const buffer=app().editing?.session.buffers.has(entry.id)?app().editing!.session.buffers.get(entry.id):undefined;
    return {documentId:entry.id,registrationId:entry.registrationId,generation,contentVersion:version(entry),revision:buffer?.revision??null,doc:buffer?.state.doc};
  };
  type Stamp=ReturnType<typeof capture>;
  const matches=(stamp:Stamp)=>{
    const current=app().getSnapshot(),entry=current.documents.find(item=>item.id===stamp.documentId);
    if(!entry||current.activeDocumentId!==stamp.documentId||current.generation!==stamp.generation||entry.registrationId!==stamp.registrationId||version(entry)!==stamp.contentVersion)return false;
    const buffer=app().editing?.session.buffers.has(entry.id)?app().editing!.session.buffers.get(entry.id):undefined;
    return (buffer?.revision??null)===stamp.revision&&buffer?.state.doc===stamp.doc;
  };
  const latestDiagram=new Map<string,number>();let diagramSequence=0;
  const dispose=()=>{
    if(disposed)return;disposed=true;lifetime.abort();bodyRun?.abort();bodyRun=undefined;
    for(const run of diagramRuns.values())run.abort();diagramRuns.clear();latestDiagram.clear();
    clearInterval(interval);interval=undefined;window.removeEventListener('pagehide',dispose);
  };
  window.addEventListener('pagehide',dispose,{once:true});
  async function image(entry:DocumentEntry,generation:number,node:HTMLImageElement,stamp:Stamp,signal:AbortSignal){
    const source=node.currentSrc||node.src;
    try{
      if(await cancellable(node.decode(),signal)===cancelled||!await frame(signal)||!await frame(signal))return;
      const width=node.naturalWidth,height=node.naturalHeight;
      const current=()=>!signal.aborted&&matches(stamp)&&node.isConnected&&visible(node)&&node.complete&&node.naturalWidth===width&&node.naturalHeight===height&&(node.currentSrc||node.src)===source;
      if(!width||!height||!current())return;
      const resourceSha256=/^(blob:|data:)/.test(source)?await cancellable((async()=>digest(new Uint8Array(await(await fetch(source,{signal})).arrayBuffer())))(),signal):null;
      if(resourceSha256===cancelled||!current())return;
      send('image-decoded',{...common(),documentId:entry.id,generation,contentVersion:stamp.contentVersion,bufferRevision:stamp.revision,resourceSha256,width,height,decoded:true});
    }catch{/* Failed or obsolete decoding cannot produce a successful marker. */}
  }
  async function body(entry:DocumentEntry,generation:number){
    if(disposed)return;
    const instance=app(),stamp=capture(entry,generation);
    const surface=(isSourceOnly(entry.kind) ? instance.editing?.workspace.shareEditor?.contentDOM : undefined) ?? root();
    const bodyNode=surface.firstElementChild,canvas=surface.querySelector<HTMLCanvasElement>('.qf-pdf-canvas');
    const current=()=>matches(stamp)&&instance.isInteractive(entry.id,generation)&&surface.isConnected&&surface.firstElementChild===bodyNode
      &&(!canvas||canvas.isConnected&&surface.querySelector('.qf-pdf-canvas')===canvas);
    if(!current())return;
    const key=`${entry.id}:${generation}:${stamp.contentVersion}:${stamp.revision??'pdf'}`;
    if(lastBody===key)return;
    bodyRun?.abort();const signal=(bodyRun=new AbortController()).signal;
    if(!await frame(signal)||!await frame(signal)||signal.aborted||!current())return;
    let painted=false,distinctPixels=0;
    if(canvas&&visible(canvas)&&canvas.width&&canvas.height){
      try{const sample=document.createElement('canvas');sample.width=64;sample.height=64;const context=sample.getContext('2d')!;context.drawImage(canvas,0,0,64,64);const pixels=context.getImageData(0,0,64,64).data,colors=new Set<number>();for(let i=0;i<pixels.length;i+=4)if(pixels[i+3])colors.add((pixels[i]<<16)|(pixels[i+1]<<8)|pixels[i+2]);distinctPixels=colors.size;painted=colors.size>1;}catch{/* Missing real pixels stays false. */}
    }
    // BufferHandle is mutable. Copy its primitive stamp and immutable Text
    // identity before SHA; composition may change Text without a revision bump.
    const text=stamp.doc?.toString(),previewText=surface.textContent?.slice(0,2048);
    const bodySha256=text===undefined?null:await cancellable(digest(new TextEncoder().encode(text)),signal);
    if(bodySha256===cancelled||signal.aborted||!current())return;
    lastBody=key;
    send('body-interactive',{...common(),documentId:entry.id,registrationId:stamp.registrationId,generation,kind:entry.kind,language:entry.language,contentVersion:stamp.contentVersion,bufferRevision:stamp.revision,bodySha256,previewText,formattingRequested:entry.kind==='code'&&entry.viewState?.kind!=='pdf'&&entry.viewState?.codePreviewFormatting===true,diagnosticCodes:(instance.editing?.diagnostics?.list(entry.id)??[]).filter(item=>item.generation===generation&&item.bufferRevision===stamp.revision).slice(0,32).map(item=>item.code.slice(0,128)),readable:visible(surface)&&!!bodyNode,interactive:true,placeholder:false,painted:entry.kind==='pdf'?painted:null,distinctPixels});
    for(const node of surface.querySelectorAll<HTMLImageElement>('img'))void image(entry,generation,node,stamp,signal);
  }
  return {
    events: {
      dispose,
      ready() {
        if(disposed||interval!==undefined)return;
        void (async()=>{if(!await frame(lifetime.signal)||!await frame(lifetime.signal))return;send('app-ready', { ...common(), documents: app().getSnapshot().documents.length, activeDocumentId: app().getSnapshot().activeDocumentId,
          openEnabled: [...document.querySelectorAll<HTMLButtonElement>('button')].some(button => !button.disabled && visible(button)) });})();
        interval ??= setInterval(() => {
          const state = app().getSnapshot(), entry = state.documents.find(item => item.id === state.activeDocumentId);
          send('resource-counters', { ...common(), activeDocumentId: entry?.id ?? null, contentVersion: entry ? version(entry) : null,
            domNodes: document.querySelectorAll('*').length, previewSurfaces: root().childElementCount,
            workerCount: null, blobCount: null, listenerCount: null, missingCounters: 'No global constructor interception; these counts require independent evidence.' });
        }, 1000);
      },
      bulk(progress, publishedThrough) { send('bulk-progress', { ...common(), progress, publishedThrough, documents: app().getSnapshot().documents.length }); },
      body(entry, generation) { void body(entry, generation).catch(error => send('failure', { documentId: entry.id, generation, code: String(error) })); },
      failed(documentId, generation, code) { send('failure', { ...common(), documentId, generation, code }); },
    },
    renderer:{
      pdfStage(event, { documentId, generation }) {
        send('pdf-stage', { ...event, documentId, generation, jsNow: performance.now(), visible: document.visibilityState === 'visible' });
      },
      diagramOptions:{onOutput(output){
      if(disposed)return;
      const key=`${output.documentId}:${output.generation}:${output.blockId}`,request=++diagramSequence;
      diagramRuns.get(key)?.abort();const run=new AbortController(),signal=run.signal;diagramRuns.set(key,run);
      latestDiagram.set(key,request);while(latestDiagram.size>128){const oldest=latestDiagram.keys().next().value!;latestDiagram.delete(oldest);diagramRuns.get(oldest)?.abort();diagramRuns.delete(oldest);}
      // The committed output belongs to the callback's version, not whichever
      // buffer happens to be current after two frames (or after hashing).
      const state=app().getSnapshot(),entry=state.documents.find(item=>item.id===output.documentId);
      if(!entry)return;
      const stamp=capture(entry,state.generation),block=root().querySelector(`[data-qf-diagram="${CSS.escape(output.blockId)}"]`),node=block?.querySelector('img');
      const source=node?.currentSrc;
      const current=()=>!signal.aborted&&latestDiagram.get(key)===request&&matches(stamp)&&app().isRendererInteractive(output.documentId,output.generation)
        &&!!block?.isConnected&&visible(block)&&!!node?.isConnected&&block.querySelector('img')===node&&visible(node)&&node.complete
        &&node.currentSrc===source&&node.naturalWidth===output.decodedWidth&&node.naturalHeight===output.decodedHeight;
      if(!current())return;
      void(async()=>{
        if(!await frame(signal)||!await frame(signal)||!current())return;
        const svgSha256=await cancellable(digest(new TextEncoder().encode(output.svg)),signal);
        if(svgSha256===cancelled||!current())return;
        send('diagram-painted',{...common(),documentId:output.documentId,generation:stamp.generation,rendererGeneration:output.generation,contentVersion:stamp.contentVersion,bufferRevision:stamp.revision,blockId:output.blockId,attempt:output.attempt,themeEpoch:output.themeEpoch,engine:output.engine,svgSha256,decodedWidth:output.decodedWidth,decodedHeight:output.decodedHeight,painted:true,sourceFallback:false});
      })().catch(error=>console.error('Diagram observation unavailable',error));
    }}},
  };
}
