import '../../src/style.css';
import {AppController} from '../../src/app/controller';
import type {DocumentStore} from '../../src/app/document-store';
import type {RenderContext,RendererAdapter} from '../../src/renderers/contracts';
import {RendererRegistry} from '../../src/app/renderer-registry';
import {nativeDocumentSource} from '../../src/app/native-document-source';
import {registerProductRenderers} from '../../src/app/product-renderers';
import type {NativeClient,ReadLease} from '../../src/native/client';
import {defaultLayout,type DocumentKind,type RegisteredDocument,type RegistrationBatch} from '../../src/domain/document';
import {readerError,ReaderFailure} from '../../src/domain/errors';
import type {SessionSnapshot} from '../../src/session/schema';
import {DEFAULT_SETTINGS} from '../../src/contracts/v03';
import {SettingsService} from '../../src/settings/service';
import {appI18n} from '../../src/i18n/app';
import {pdfSample} from '../pdf/samples';
import type { ListSearchOutcome, ListSearchRun } from '../../src/app/reading-list-search';
import type {CommandIntent} from '../../src/app/command-router';
import {generatedBody,generatedDocument,recentGeneratedFixture} from './recent-generated-native';
const text=Array.from({length:80},(_,i)=>`## Section ${i}\n\nReading paragraph ${i}.\n`).join('\n');
const docs:RegisteredDocument[]=[
 {id:'md',fileRef:'ref-md',kind:'markdown',displayName:'readme.md',displayPath:'/fixtures/a/readme.md'},
 {id:'html',fileRef:'ref-html',kind:'html',displayName:'static.html',displayPath:'/fixtures/static.html'},
 {id:'pdf',fileRef:'ref-pdf',kind:'pdf',displayName:'book.pdf',displayPath:'/fixtures/book.pdf'},
 {id:'other',fileRef:'ref-other',kind:'markdown',displayName:'readme.md',displayPath:'/fixtures/b/readme.md'}];
const bodies=new Map<string,Uint8Array>([
 ['md',new TextEncoder().encode('# Root\n\n### Child\n\n#### Grandchild\n\n[Next](static.html)\n\n[Outside](../outside.md)\n\n![missing](missing.png)\n\n![remote](https://invalid.example/image.png)\n\n```mermaid\nflowchart LR\nA[中文] --> B[Done]\n```\n\n'+text)],
 ['other',new TextEncoder().encode('# Other\n\n'+text)],
 ['html',new TextEncoder().encode('<!doctype html><html><body><h1>HTML Root</h1><a href="next.md">Next document</a>'+Array.from({length:50},(_,i)=>`<h2 id="h${i}">HTML Section ${i}</h2><p style="height:100px">Paragraph ${i}</p>`).join('')+'</body></html>')],
 ['pdf',new Uint8Array(pdfSample({pages:8,outline:true}))]]);
const sidebarDocs=Array.from({length:30},(_,i):RegisteredDocument=>{
 const template=docs[i===18?2:i===17?1:3],id=`sidebar-${i}`;
 const displayName=`同名长文件名_年度归档与项目说明_${'long_filename_'.repeat(5)}.${template.kind==='markdown'?'md':template.kind}`;
 bodies.set(id,bodies.get(template.id)!);
 return {...template,id,fileRef:`ref-${id}`,displayName,displayPath:`/fixtures/long-parent-${i}/${displayName}`};
});
docs.push(...sidebarDocs);
const leases=new Map<string,ReadLease>();const ended:string[]=[];const failed=new Set<string>();
let saved:SessionSnapshot={schemaVersion:2,revision:0,order:{pinnedIds:[],readingIds:[]},documents:[],activeDocumentId:null,layout:defaultLayout()};
let app!:AppController,commandHandler:(intent:CommandIntent)=>void=()=>{};let pickerCalls=0,gestures=0,saveFailure=false;const linkTargets=new Map<string,string>();const finished:Array<{id:string;exit:boolean}>=[];
let pickerGate: Promise<void> | undefined, dropGate: Promise<void> | undefined;
let releasePicker: (()=>void) | undefined, releaseDrop: (()=>void) | undefined;
let pickerResult: RegistrationBatch = { successes: [], failures: [] }, dropHandler: (token: string)=>void = ()=>{}, dropClaims = 0;
const dropBatches = new Map<string, RegistrationBatch>();
const registrationBatch = (ids: string[]): RegistrationBatch => ({ successes: ids.map((id,inputIndex)=>({inputIndex,document:docs.find(doc=>doc.id===id)!})), failures:[] });
let readGate: Promise<void> | undefined, saveGate: Promise<void> | undefined, reselectGate: Promise<void> | undefined;
let releaseReads: (()=>void) | undefined, releaseSaves: (()=>void) | undefined, releaseReselect: (()=>void) | undefined;
const client={
 async beginRead(documentId:string,generation:number){await readGate;if(failed.has(documentId))throw new ReaderFailure(readerError('FILE_NOT_FOUND','test'));
 const doc=docs.find(d=>d.id===documentId)!;const lease={documentId,generation,kind:doc.kind as ReadLease['kind'],readToken:crypto.randomUUID(),sizeBytes:bodies.get(documentId)!.byteLength,modifiedMs:0,resourceRootLabel:'fixtures'};leases.set(lease.readToken,lease);return lease;},
 async readRange(token:string,offset:number,length:number){const lease=leases.get(token)!;return bodies.get(lease.documentId)!.slice(offset,offset+length).buffer;},
 async endRead(token:string){leases.delete(token);ended.push(token);},
 async pickDocuments(){pickerCalls++;await pickerGate;const result=pickerResult;pickerResult={successes:[],failures:[]};return result;},
 async claimDrop(token:string){dropClaims++;await dropGate;const result=dropBatches.get(token)!;dropBatches.delete(token);return result;},async reselectDocument(){await reselectGate;return docs[3];},async releaseDocument(){},
 async restoreSession(){return {snapshot:saved,references:saved.documents.map(d=>({...docs.find(doc=>doc.id===d.id)!,fileRef:d.fileRef}))};},
 async saveSession(snapshot:SessionSnapshot){await saveGate;if(saveFailure)throw new Error('disk');saved=structuredClone(snapshot);return {committedRevision:snapshot.revision};},
 async resolveResource(){throw new ReaderFailure(readerError('RESOURCE_MISSING','resource'));}, async readResource(){return new ArrayBuffer(0);},
 async finishClose(id:string,exit:boolean){finished.push({id,exit});},async setWindowSize(){},async registerLink(_readToken:string,reference:string){const linkId=crypto.randomUUID();linkTargets.set(linkId,reference);return {linkId,kind:'local' as const};},
 async issueLinkGesture(){gestures++;return 'gesture';},async resolveDocumentLink(_readToken:string,linkId:string){if(linkTargets.get(linkId)?.startsWith('../'))throw new ReaderFailure(readerError('LINK_REJECTED','local-link'));return docs[1];},async openExternalLink(){},
 async onDrop(handler:typeof dropHandler){dropHandler=handler;return ()=>{if(dropHandler===handler)dropHandler=()=>{};};},async onClose(){return ()=>{};},async onCommand(handler:typeof commandHandler){commandHandler=handler;return ()=>{};},
} as unknown as NativeClient;
const recentMode = new URLSearchParams(location.search).get('recent-generated');
const recent = recentMode === 'unconfigured' || recentMode === 'configured' || recentMode === 'unavailable'
  || recentMode === 'stale' || recentMode === 'limited'
  ? recentGeneratedFixture(recentMode, () => client.pickDocuments())
  : undefined;
const initialSettings = { value: DEFAULT_SETTINGS, writable: true, diagnostics: [] };
const settingsRuntime = recent && new SettingsService({
  read: async () => initialSettings,
  write: async request => ({ ...request.value, revision: request.expectedRevision + 1 }),
}, initialSettings);
if (recent) {
 docs.push(generatedDocument);
 bodies.set(generatedDocument.id, new TextEncoder().encode(generatedBody));
 Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string) => {
  if (command !== 'show_main_window') throw new Error(`Unexpected window command ${command}`);
 } } });
}
const source=nativeDocumentSource(client,error=>app.shell.showError(error));
// This fixture intentionally exercises the legacy read-only split surface.
// Real default-preview behavior lives in product-editing/experience.spec.ts.
class LegacySplitRegistry extends RendererRegistry {
 override registerLoader(kind: DocumentKind, loader: (context: RenderContext) => Promise<RendererAdapter>): () => void {
  return super.registerLoader(kind, async context => {
   const adapter = await loader(context), restore = adapter.restore.bind(adapter);
   adapter.restore = async view => {
    const splitView = view.kind === 'markdown' ? {...view, mode: 'split' as const, wrap: false} : view;
    await restore(splitView);
    if (view.kind === 'markdown') {
     (app as unknown as {store: DocumentStore}).store.dispatch({type:'VIEW_CHANGED',documentId:context.documentId,generation:context.generation,viewState:splitView});
     app.shell.render(app.getSnapshot());
    }
   };
   return adapter;
  });
 }
}
const searches: { terms: readonly string[]; targets: readonly string[]; signal: AbortSignal; complete(rows: ListSearchOutcome[]): void }[] = [];
const listSearch: ListSearchRun = (terms, targets, signal, results) => new Promise(resolve => {
 searches.push({ terms, targets: targets.map(target => target.documentId), signal,
  complete: rows => { results(rows); resolve(); } });
});
function create(){const registry=new LegacySplitRegistry();app=new AppController(document.querySelector('#app')!,client,registry,source,{ ...recent?.options, settingsRuntime, listSearch: async () => listSearch });registerProductRenderers(registry,client,source,app.commands,context=>app.isRendererInteractive(context.documentId,context.generation));return app;}
create();
await app.initialize();
const testing={
 setLocale:(locale:Parameters<typeof appI18n.setPreference>[0])=>appI18n.setPreference(locale),
 searches:()=>searches.map(({terms,targets,signal})=>({terms,targets,aborted:signal.aborted})),
 finishSearch:(index:number,rows:ListSearchOutcome[])=>searches[index].complete(rows),

 picker:(ids:string[])=>{pickerResult=registrationBatch(ids);},
 holdPicker:(hold:boolean)=>{if(hold)pickerGate=new Promise(resolve=>{releasePicker=resolve;});else{releasePicker?.();pickerGate=undefined;}},
 holdDrops:(hold:boolean)=>{if(hold)dropGate=new Promise(resolve=>{releaseDrop=resolve;});else{releaseDrop?.();dropGate=undefined;}},
 drop:(ids:string[])=>{const token=crypto.randomUUID();dropBatches.set(token,registrationBatch(ids));dropHandler(token);},
 holdReselect:(hold:boolean)=>{if(hold)reselectGate=new Promise(resolve=>{releaseReselect=resolve;});else{releaseReselect?.();reselectGate=undefined;}},
 holdReads:(hold:boolean)=>{if(hold)readGate=new Promise(resolve=>{releaseReads=resolve;});else{releaseReads?.();readGate=undefined;}},
 holdSaves:(hold:boolean)=>{if(hold)saveGate=new Promise(resolve=>{releaseSaves=resolve;});else{releaseSaves?.();saveGate=undefined;}},
 app:()=>app,open:(ids:string[])=>app.acceptBatch({successes:ids.map((id,inputIndex)=>({inputIndex,document:docs.find(d=>d.id===id)!})),failures:[]}),
 openMany:()=>app.acceptBatch({successes:sidebarDocs.map((document,inputIndex)=>({inputIndex,document})),failures:[]}),
 finished:()=>finished,snapshot:()=>app.getSnapshot(),saved:()=>saved,leases:()=>leases.size,ended:()=>ended.length,
 fail:(id:string,on:boolean)=>on?failed.add(id):failed.delete(id),saveFailure:(on:boolean)=>{saveFailure=on;},
 command:(command:CommandIntent['command'],operationId:string=crypto.randomUUID())=>commandHandler({command,operationId}),counts:()=>({pickerCalls,gestures,dropClaims}),
 recentOpens:()=>recent?.opened.slice()??[],
 recentCalls:()=>recent?.calls.slice()??[],
 generatedDocument,
 async restart(){await app.flush();await app.dispose();create();await app.initialize();},
 update:(id:string,text:string)=>bodies.set(id,new TextEncoder().encode(text)),
};
Object.assign(window,{shellTest:testing});
declare global{interface Window{shellTest:typeof testing}}
