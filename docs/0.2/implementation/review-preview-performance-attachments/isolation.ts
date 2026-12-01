import { TextPreviewHost } from '../../../../src/app/text-preview-host';
import { createTextProductRendererFactory } from '../../../../src/app/text-product-renderers';
import { domRendererSurface } from '../../../../src/app/renderer-host';
import { defaultViewState, type DocumentEntry } from '../../../../src/domain/document';
import type { TextPreviewHostEvent } from '../../../../src/app/text-preview-host';
import type { FormatLanguage } from '../../../../src/formatters/contracts';
const OriginalWorker = window.Worker;
const records: Array<{ id: number; terminated: number; requests: string[]; replies: string[] }> = [];
window.Worker = class extends OriginalWorker {
  record: typeof records[number];
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options); this.record = { id: records.length, terminated: 0, requests: [], replies: [] }; records.push(this.record);
    this.addEventListener('message', e => { if (e.data?.stamp) this.record.replies.push(e.data.stamp.documentId); });
  }
  override postMessage(data: any, options: any = []) { if (data?.stamp) this.record.requests.push(data.stamp.documentId); super.postMessage(data, options); }
  override terminate() { this.record.terminated++; super.terminate(); }
};
const client = { async resolveResource(): Promise<never> { throw new Error('NO_RESOURCE'); }, async readResource(): Promise<never> { throw new Error('NO_RESOURCE'); }, async registerLink() { return { linkId: 'x', kind: 'external' as const }; }, async issueLinkGesture() { return 'gesture'; }, async resolveDocumentLink(): Promise<never> { throw new Error('NO_LINK'); }, async openExternalLink() {} };
const resources = { own() {}, async dispose() {} };
const hosts = new Map<string, { host: TextPreviewHost; generation: number; revision: number; events: TextPreviewHostEvent[] }>();
for (const id of ['a','b']) {
  const events: TextPreviewHostEvent[] = [], factory = createTextProductRendererFactory({ client });
  hosts.set(id, { host: new TextPreviewHost({ factory, surface: domRendererSurface(document.querySelector<HTMLElement>(`#${id}`)!), onEvent: e => events.push(e) }), generation: 0, revision: 0, events });
}
const stats = () => ({ workers: structuredClone(records), live: records.filter(r => !r.terminated).length, events: Object.fromEntries([...hosts].map(([id,h])=>[id,h.events.map(e=>({type:e.type,revision:e.stamp.bufferRevision}))])) });
const api = {
  async open(id: string, language: FormatLanguage, text: string) {
    const h=hosts.get(id)!; h.revision=0;
    await h.host.activate({ id, kind: 'code', viewState: defaultViewState('code') } as DocumentEntry, ++h.generation,
      { snapshot: { documentId:id,kind:'code',language,text,bufferRevision:0 },resources,resourceScopeToken:'scope' });
    return stats();
  },
  async update(id:string,text:string) { const h=hosts.get(id)!; await h.host.update({documentId:id,kind:'code',language:'json',text,bufferRevision:++h.revision}); return stats(); },
  async clear(id:string) { const h=hosts.get(id)!; await h.host.clear(++h.generation); return stats(); },
  async dispose(id:string) { await hosts.get(id)!.host.dispose(); return stats(); },
  stats,
};
Object.assign(window,{isolation:api});
