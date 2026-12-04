import {beforeEach,afterEach,expect,test,vi} from 'vitest';
import type {AppController} from '../../src/app/controller';
import {createPerformanceObserver} from '../../src/performance/observer';
const invoke=vi.hoisted(()=>vi.fn(async(_command:string,_args?:{observation?:{event:string;data:unknown}})=>({enabled:true})));
vi.mock('@tauri-apps/api/core',()=>({invoke}));
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return{promise,resolve};}
const ticks=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
function fixture(){
 const entry={id:'a',registrationId:'owner-a',kind:'code',language:'python'};
 const buffer={revision:1,baseVersion:'base-a',state:{doc:{toString:()=> 'old text'}}};
 let current={activeDocumentId:'a',generation:7,documents:[entry]};
 const image={isConnected:true,complete:true,naturalWidth:8,naturalHeight:8,currentSrc:'blob:first',async decode(){},getBoundingClientRect:()=>({top:0,left:0,right:100,bottom:100,width:100,height:100})};
 const block={isConnected:true,querySelector:()=>image,getBoundingClientRect:image.getBoundingClientRect};
 const surface={isConnected:true,firstElementChild:{},childElementCount:1,textContent:'old rendered text',getBoundingClientRect:image.getBoundingClientRect,querySelector:(selector:string)=>selector.includes('data-qf-diagram')?block:null,querySelectorAll:()=>[] as unknown[]};
 const app={getSnapshot:()=>current,isInteractive:(id:string,generation:number)=>current.activeDocumentId===id&&current.generation===generation,isRendererInteractive:(id:string,generation:number)=>current.activeDocumentId===id&&current.generation===generation,editing:{workspace:{previewRoot:surface},session:{buffers:{has:()=>true,get:()=>buffer}}},shell:{rendererRoot:surface}} as unknown as AppController;
 const observer=createPerformanceObserver(()=>app);
 return{app,observer,entry,buffer,image,block,surface,navigate(){current={...current,activeDocumentId:'b',generation:8};},events:(event:string)=>invoke.mock.calls.filter(call=>call[1]?.observation?.event===event).map(call=>call[1]!.observation!.data)};
}
beforeEach(()=>{invoke.mockClear();vi.stubGlobal('window',new EventTarget());vi.stubGlobal('cancelAnimationFrame',vi.fn());vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{queueMicrotask(()=>callback(0));return 1;});vi.stubGlobal('getComputedStyle',()=>({visibility:'visible',display:'block'}));vi.stubGlobal('innerHeight',800);vi.stubGlobal('innerWidth',1180);vi.stubGlobal('CSS',{escape:(value:string)=>value});const events=new EventTarget();vi.stubGlobal('document',{visibilityState:'visible',hasFocus:()=>true,querySelectorAll:()=>[],addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events)});});
afterEach(()=>{window.dispatchEvent(new Event('pagehide'));vi.restoreAllMocks();vi.unstubAllGlobals();});
test('body SHA in flight then same-base same-generation edit never pairs old text with new revision',async()=>{
 const f=fixture(),hash=deferred<ArrayBuffer>();const digest=vi.spyOn(crypto.subtle,'digest').mockReturnValueOnce(hash.promise);
 f.observer.events.body(f.entry as never,7);await ticks();expect(digest).toHaveBeenCalledTimes(1);
 f.buffer.revision=2;f.buffer.state={doc:{toString:()=> 'new text'}};hash.resolve(new Uint8Array(32).buffer);await ticks();
 expect(f.events('body-interactive')).toHaveLength(0);
});
test('body composition-like text change with unchanged revision/base is rejected after digest',async()=>{
 const f=fixture(),hash=deferred<ArrayBuffer>();vi.spyOn(crypto.subtle,'digest').mockReturnValueOnce(hash.promise);
 f.observer.events.body(f.entry as never,7);await ticks();f.buffer.state={doc:{toString:()=> 'composing text'}};hash.resolve(new Uint8Array(32).buffer);await ticks();expect(f.events('body-interactive')).toHaveLength(0);
});
const output={phase:'committed' as const,documentId:'a',generation:7,blockId:'diagram-1',attempt:1,engine:'mermaid' as const,theme:'light' as const,themeEpoch:0,svg:'<svg>first</svg>',width:8,height:8,decodedWidth:8,decodedHeight:8,svgNodes:1,diagramType:'sequence',cacheHit:false};
test('diagram digest in flight then navigation/disconnected old image cannot emit painted',async()=>{
 const f=fixture(),hash=deferred<ArrayBuffer>();vi.spyOn(crypto.subtle,'digest').mockReturnValueOnce(hash.promise);
 f.observer.renderer.diagramOptions!.onOutput!(output);await ticks();f.navigate();f.image.isConnected=false;hash.resolve(new Uint8Array(32).buffer);await ticks();expect(f.events('diagram-painted')).toHaveLength(0);
});
test('same-generation newer diagram attempt invalidates pending old output even with connected old node',async()=>{
 const f=fixture(),first=deferred<ArrayBuffer>(),second=deferred<ArrayBuffer>();vi.spyOn(crypto.subtle,'digest').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
 f.observer.renderer.diagramOptions!.onOutput!(output);await ticks();f.observer.renderer.diagramOptions!.onOutput!({...output,attempt:2,svg:'<svg>new</svg>'});await ticks();first.resolve(new Uint8Array(32).buffer);await ticks();expect(f.events('diagram-painted')).toHaveLength(0);second.resolve(new Uint8Array(32).buffer);await ticks();expect(f.events('diagram-painted')).toHaveLength(1);
});
test('stable body copies exact revision/owner/version with its digest',async()=>{
 const f=fixture();vi.spyOn(crypto.subtle,'digest').mockResolvedValue(new Uint8Array(32).fill(1).buffer);f.observer.events.body(f.entry as never,7);await ticks();expect(f.events('body-interactive')).toMatchObject([{documentId:'a',registrationId:'owner-a',generation:7,contentVersion:'base-a',bufferRevision:1,bodySha256:'01'.repeat(32),readable:true,interactive:true}]);
});
test('image digest in flight rejects same node changed source and version',async()=>{
 const f=fixture(),imageHash=deferred<ArrayBuffer>();f.surface.querySelectorAll=()=>[f.image];vi.stubGlobal('fetch',async()=>({arrayBuffer:async()=>new Uint8Array([1]).buffer}));
 const hashes=vi.spyOn(crypto.subtle,'digest').mockResolvedValueOnce(new Uint8Array(32).buffer).mockReturnValueOnce(imageHash.promise);
 f.observer.events.body(f.entry as never,7);await ticks();expect(hashes).toHaveBeenCalledTimes(2);f.image.currentSrc='blob:new';f.buffer.baseVersion='base-b';imageHash.resolve(new Uint8Array(32).buffer);await ticks();expect(f.events('image-decoded')).toHaveLength(0);
});
test('diagram digest in flight rejects same generation changed registration owner',async()=>{
 const f=fixture(),hash=deferred<ArrayBuffer>();vi.spyOn(crypto.subtle,'digest').mockReturnValueOnce(hash.promise);f.observer.renderer.diagramOptions!.onOutput!(output);await ticks();f.entry.registrationId='owner-b';hash.resolve(new Uint8Array(32).buffer);await ticks();expect(f.events('diagram-painted')).toHaveLength(0);
});

test.each(['source','version'] as const)('reviewer image isolates changed %s during digest',async change=>{
 const f=fixture(),pending=deferred<ArrayBuffer>();f.surface.querySelectorAll=()=>[f.image];vi.stubGlobal('fetch',async()=>({arrayBuffer:async()=>new Uint8Array([9]).buffer}));
 const hash=vi.spyOn(crypto.subtle,'digest').mockResolvedValueOnce(new Uint8Array(32).fill(1).buffer).mockReturnValueOnce(pending.promise);
 f.observer.events.body(f.entry as never,7);await ticks();expect(hash).toHaveBeenCalledTimes(2);
 if(change==='source')f.image.currentSrc='blob:replacement';else f.buffer.baseVersion='replacement-base';
 pending.resolve(new Uint8Array(32).fill(7).buffer);await ticks();expect(f.events('image-decoded')).toHaveLength(0);
});
test('reviewer stable image retains its captured resource digest and original content stamp',async()=>{
 const f=fixture(),pending=deferred<ArrayBuffer>();f.surface.querySelectorAll=()=>[f.image];vi.stubGlobal('fetch',async()=>({arrayBuffer:async()=>new Uint8Array([9]).buffer}));
 vi.spyOn(crypto.subtle,'digest').mockResolvedValueOnce(new Uint8Array(32).fill(1).buffer).mockReturnValueOnce(pending.promise);
 f.observer.events.body(f.entry as never,7);await ticks();pending.resolve(new Uint8Array(32).fill(7).buffer);await ticks();
 expect(f.events('image-decoded')).toMatchObject([{documentId:'a',generation:7,contentVersion:'base-a',bufferRevision:1,resourceSha256:'07'.repeat(32),width:8,height:8,decoded:true}]);
});
test('reviewer pending visible frames must not relabel an old committed diagram with a later buffer revision',async()=>{
 const f=fixture(),pending=deferred<ArrayBuffer>(),frames:FrameRequestCallback[]=[];
 vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{frames.push(cb);return frames.length;});
 const hash=vi.spyOn(crypto.subtle,'digest').mockReturnValueOnce(pending.promise);
 f.observer.renderer.diagramOptions!.onOutput!(output);expect(frames).toHaveLength(1);
 frames.shift()!(0);await ticks();expect(frames).toHaveLength(1);
 f.buffer.revision=2;f.buffer.state={doc:{toString:()=> 'later edited source, old diagram still displayed'}};
 frames.shift()!(1);await ticks();pending.resolve(new Uint8Array(32).fill(4).buffer);await ticks();
 expect(f.events('diagram-painted')).toHaveLength(0);expect(hash).not.toHaveBeenCalled();
});
test('body ready callback freezes its original stamp before either visible frame',async()=>{
 const f=fixture(),frames:FrameRequestCallback[]=[];vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{frames.push(cb);return frames.length;});
 const hash=vi.spyOn(crypto.subtle,'digest').mockResolvedValue(new Uint8Array(32).fill(5).buffer);
 f.observer.events.body(f.entry as never,7);expect(frames).toHaveLength(1);frames.shift()!(0);await ticks();
 f.buffer.revision=2;f.buffer.state={doc:{toString:()=> 'new source while old ready surface remains'}};
 frames.shift()!(1);await ticks();expect(f.events('body-interactive')).toHaveLength(0);expect(hash).not.toHaveBeenCalled();
});
test('stable committed diagram retains the exact callback stamp through both visible frames',async()=>{
 const f=fixture();vi.spyOn(crypto.subtle,'digest').mockResolvedValue(new Uint8Array(32).fill(6).buffer);f.observer.renderer.diagramOptions!.onOutput!(output);await ticks();
 expect(f.events('diagram-painted')).toMatchObject([{documentId:'a',generation:7,rendererGeneration:7,contentVersion:'base-a',bufferRevision:1,attempt:1,svgSha256:'06'.repeat(32)}]);
});
test('read-only body receipt retains bounded current-format diagnostics so readable fallback is not a formatter pass',async()=>{
 const f=fixture();Object.assign(f.entry,{viewState:{kind:'code',codePreviewFormatting:true}});Object.assign(f.app.editing!,{diagnostics:{list:()=>[{generation:7,bufferRevision:1,code:'FORMAT_TIMEOUT'},{generation:6,bufferRevision:1,code:'OLD_ERROR'},{generation:7,bufferRevision:0,code:'OLD_REVISION'}]}});
 // Existing stable body still emits a readability proof. The selected format
 // flag is separate, and the external driver requires no FORMAT_* fallback.
 vi.spyOn(crypto.subtle,'digest').mockResolvedValue(new Uint8Array(32).buffer);f.observer.events.body(f.entry as never,7);await ticks();expect(f.events('body-interactive')).toMatchObject([{formattingRequested:true,diagnosticCodes:['FORMAT_TIMEOUT']}]);
});

function hiddenFixture(){
 const listeners=new Map<EventListenerOrEventListenerObject,boolean>();
 const target={dispatchEvent(event:Event){for(const [listener,once] of [...listeners]){if(once)listeners.delete(listener);if(typeof listener==='function')listener(event);else listener.handleEvent(event);}return true;}};
 vi.stubGlobal('document',{visibilityState:'hidden',hasFocus:()=>false,querySelectorAll:()=>[],addEventListener:(type:string,listener:EventListenerOrEventListenerObject,options?:AddEventListenerOptions)=>{if(type==='visibilitychange'&&!listeners.has(listener))listeners.set(listener,options?.once===true);},removeEventListener:(type:string,listener:EventListenerOrEventListenerObject)=>{if(type==='visibilitychange')listeners.delete(listener);}});
 const windowTarget=new EventTarget();vi.stubGlobal('window',windowTarget);vi.stubGlobal('cancelAnimationFrame',vi.fn());
 return{target,listeners,windowTarget};
}
test('RV012 hidden body supersession keeps one current frame wait and disposal removes it',async()=>{
 const hidden=hiddenFixture(),f=fixture();for(let i=1;i<=40;i++){f.buffer.revision=i;f.buffer.state={doc:{toString:()=>`version ${i}`}};f.observer.events.body(f.entry as never,7);await ticks();}
 expect(hidden.listeners.size).toBe(1);(f.observer.events as {dispose?:()=>void}).dispose?.();await ticks();expect(hidden.listeners.size).toBe(0);
});
test('RV012 hidden diagram replacements and bounded eviction cancel old frame waits',async()=>{
 const hidden=hiddenFixture(),f=fixture();for(let i=0;i<40;i++)f.observer.renderer.diagramOptions!.onOutput!({...output,attempt:i+1});await ticks();expect(hidden.listeners.size).toBe(1);
 for(let i=0;i<140;i++)f.observer.renderer.diagramOptions!.onOutput!({...output,blockId:`diagram-${i}`});await ticks();expect(hidden.listeners.size).toBeLessThanOrEqual(128);
 (f.observer.events as {dispose?:()=>void}).dispose?.();await ticks();expect(hidden.listeners.size).toBe(0);
});
test('RV012 pagehide cancels ready/body/diagram waits and interval without late events',async()=>{
 vi.useFakeTimers();try{const hidden=hiddenFixture(),f=fixture();f.observer.events.ready();f.observer.events.body(f.entry as never,7);f.observer.renderer.diagramOptions!.onOutput!(output);await ticks();expect(hidden.listeners.size).toBe(3);
 hidden.windowTarget.dispatchEvent(new Event('pagehide'));await ticks();expect(hidden.listeners.size).toBe(0);expect(vi.getTimerCount()).toBe(0);
 Object.assign(document,{visibilityState:'visible'});hidden.target.dispatchEvent(new Event('visibilitychange'));await ticks();expect(f.events('app-ready')).toHaveLength(0);expect(f.events('body-interactive')).toHaveLength(0);expect(f.events('diagram-painted')).toHaveLength(0);
 }finally{vi.useRealTimers();}
});
test('RV012 latest hidden body resumes exact visible proof after old version is cancelled',async()=>{
 const hidden=hiddenFixture(),f=fixture();vi.spyOn(crypto.subtle,'digest').mockResolvedValue(new Uint8Array(32).fill(8).buffer);
 f.observer.events.body(f.entry as never,7);f.buffer.revision=2;f.buffer.state={doc:{toString:()=> 'latest visible text'}};f.observer.events.body(f.entry as never,7);await ticks();
 Object.assign(document,{visibilityState:'visible',hasFocus:()=>true});hidden.target.dispatchEvent(new Event('visibilitychange'));await ticks();expect(f.events('body-interactive')).toMatchObject([{bufferRevision:2,bodySha256:'08'.repeat(32),visible:true,focused:true}]);expect(f.events('body-interactive')).toHaveLength(1);expect(hidden.listeners.size).toBe(0);
});
test('RV012 disposal cancels an already queued RAF and suppresses its late callback',async()=>{
 const frames=new Map<number,FrameRequestCallback>();let sequence=0;
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{frames.set(++sequence,callback);return sequence;});
 const cancel=vi.fn((id:number)=>{frames.delete(id);});vi.stubGlobal('cancelAnimationFrame',cancel);
 const f=fixture();f.observer.events.body(f.entry as never,7);const old=frames.get(1)!;
 f.observer.events.dispose?.();await ticks();expect(cancel).toHaveBeenCalledWith(1);expect(frames.size).toBe(0);
 old(0);await ticks();expect(f.events('body-interactive')).toHaveLength(0);
});
test('RV012 ready is idempotent while hidden and dispose cancels its single wait',async()=>{
 vi.useFakeTimers();try{const hidden=hiddenFixture(),f=fixture();for(let i=0;i<20;i++)f.observer.events.ready();await ticks();
 expect(hidden.listeners.size).toBe(1);expect(vi.getTimerCount()).toBe(1);f.observer.events.dispose?.();await ticks();
 expect(hidden.listeners.size).toBe(0);expect(vi.getTimerCount()).toBe(0);
 }finally{vi.useRealTimers();}
});
test('RV012 disposal during image decode or digest cannot emit a late proof',async()=>{
 const f=fixture(),decoding=deferred<void>();f.surface.querySelectorAll=()=>[f.image];f.image.decode=()=>decoding.promise;
 const hash=vi.spyOn(crypto.subtle,'digest').mockResolvedValue(new Uint8Array(32).buffer);
 f.observer.events.body(f.entry as never,7);await ticks();expect(f.events('body-interactive')).toHaveLength(1);
 f.observer.events.dispose?.();decoding.resolve();await ticks();expect(hash).toHaveBeenCalledTimes(1);expect(f.events('image-decoded')).toHaveLength(0);
});
