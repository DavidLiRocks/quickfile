import type { BulkAck, BulkProgress, BulkSegment, CancelBatch } from '../contracts/v03-bulk';
import { validateBulk } from '../contracts/v03-bulk';
import { mergeBulkProgress, type BulkOpenClient } from '../native/bulk-open-client';
import { ReaderFailure, readerError } from '../domain/errors';
import type { RegistrationBatch } from '../domain/document';
import { documentEntry, type DocumentStore, type DocumentAction } from './document-store';
import type { SessionCoordinator } from '../session/coordinator';
import { sessionContent } from '../session/snapshot';
import {validRetirement,type RetireOpenBatch,type RetireReply} from '../native/bulk-retirement';

export interface BulkPublicationCheckpoint {
  batchId: string;
  publishedThrough: number;
  pendingAck: BulkAck | null;
  cancellation: CancelBatch | null;
  retirement?:{request:RetireOpenBatch;progress:BulkProgress};
}
interface Batch {
  id: string; intent: number | null; fresh: boolean; published: number; progress: BulkProgress | null;
  pending: BulkSegment | null; ack: BulkAck | null; cancellation: CancelBatch | null;
  // The first cancellation owns its cause. Recovery from a saved operation has no new close intent.
  cancellationClose?: string;
  cancelRequested: boolean; needsPersistence: boolean; lastSuccess: string | null; activated: boolean;
  running: Promise<BulkProgress> | null; cancelling: Promise<BulkProgress> | null;
  busyWait:{timer:ReturnType<typeof setTimeout>;wake():void}|null;
  retirement?:{request:RetireOpenBatch;progress:BulkProgress};retired:boolean;
}
export interface BulkOpenOptions {
  native: BulkOpenClient;
  store: Pick<DocumentStore, 'getSnapshot' | 'dispatch'>;
  session: Pick<SessionCoordinator, 'updateLazy' | 'flush'> & Partial<Pick<SessionCoordinator,'committedRevision'>>;
  retire?:(request:RetireOpenBatch)=>Promise<RetireReply>;
  /** Integration owner retains this small cursor/operation journal. It must
   * throw on a failed checkpoint write; ACK is not sent before this callback. */
  checkpoint: (value: BulkPublicationCheckpoint) => void;
  progress?: (value: BulkProgress, publishedThrough: number) => void;
  yieldToUI?: () => Promise<void>;
  now?: () => number;
  operationId?: () => string;
  /** Controller owns the active reader/IME/fullscreen lifecycle. */
  beforeStep?:()=>Promise<void>;
  publishing?:(active:boolean)=>void;
  published?:(segment:BulkSegment,progress:BulkProgress)=>void;
  settled?:(batchId:string)=>void;
}
function failure(code: string): never { throw new ReaderFailure(readerError(code, 'bulk-open')); }

/** Independent production coordinator. Uses real Store actions and the actual
 * lazy SessionCoordinator boundary; owns no editor/baseline/read capability.
 * Controller integration must advance navigation intent on every newer manual
 * selection/open/close, and supply an owner-verified checkpoint after recovery.
 */
export class BulkOpenCoordinator {
  private readonly batches = new Map<string, Batch>();
  private navigation = 0;
  private disposed=false;
  private retirementModule:Promise<typeof import('./bulk-retirement')>|null=null;
  constructor(private readonly options: BulkOpenOptions) {}
  newNavigationIntent(): number {
    if (this.navigation === Number.MAX_SAFE_INTEGER) failure('BULK_INTENT_EXHAUSTED');
    return ++this.navigation;
  }
  checkpoint(batchId: string): BulkPublicationCheckpoint {
    const batch = this.batches.get(batchId); if (!batch) failure('BULK_PUBLICATION_RECOVERY');
    return structuredClone({ batchId, publishedThrough: batch.published, pendingAck: batch.ack, cancellation: batch.cancellation,...(batch.retirement?{retirement:batch.retirement}:{}) });
  }
  private emitCheckpoint(batch: Batch): void { this.options.checkpoint(this.checkpoint(batch.id)); }
  private dispatch(action:DocumentAction):void {
    this.options.publishing?.(true);
    try{this.options.store.dispatch(action);}finally{this.options.publishing?.(false);}
  }
  private create(batchId: string, intent: number | null, checkpoint?: BulkPublicationCheckpoint): Batch {
    if(this.disposed)failure('CANCELLED');
    const existing = this.batches.get(batchId);
    // Repeated wakes cannot promote an old batch to a newer navigation intent.
    if (existing) return existing;
    if (this.batches.size >= 64) failure('BULK_COORDINATOR_CAPACITY');
    const probe = { batchId, operationId: '00000000-0000-4000-8000-000000000000' };
    if (!validateBulk('cancelBatch', probe)) failure('IPC_PAYLOAD_INVALID');
    if (checkpoint && (checkpoint.batchId !== batchId || !Number.isSafeInteger(checkpoint.publishedThrough)
      || checkpoint.publishedThrough < -1 || checkpoint.publishedThrough > 39
      || (checkpoint.pendingAck && (!validateBulk('bulkAck', checkpoint.pendingAck) || checkpoint.pendingAck.batchId !== batchId))
      || (checkpoint.cancellation && (!validateBulk('cancelBatch', checkpoint.cancellation) || checkpoint.cancellation.batchId !== batchId)))) failure('IPC_PAYLOAD_INVALID');
    if(checkpoint&&checkpoint.retirement!==undefined&&(!checkpoint.retirement||!validRetirement(checkpoint.retirement.request)||checkpoint.retirement.request.batchId!==batchId||checkpoint.retirement.request.publishedThrough!==checkpoint.publishedThrough||!validateBulk('bulkProgress',checkpoint.retirement.progress)||checkpoint.retirement.progress.batchId!==batchId||checkpoint.retirement.progress.status==='active'||checkpoint.retirement.progress.nextSegmentIndex!==checkpoint.publishedThrough+1))failure('IPC_PAYLOAD_INVALID');
    const batch: Batch = { id: batchId, intent, fresh: !checkpoint, published: checkpoint?.publishedThrough ?? -1, progress: null,
      pending: null, ack: checkpoint?.pendingAck ? structuredClone(checkpoint.pendingAck) : null,
      cancellation: checkpoint?.cancellation ? structuredClone(checkpoint.cancellation) : null,
      cancelRequested: !!checkpoint?.cancellation, needsPersistence: false, lastSuccess: null, activated: false, running: null, cancelling: null,busyWait:null,retirement:checkpoint?.retirement?structuredClone(checkpoint.retirement):undefined,retired:false };
    this.batches.set(batchId, batch); return batch;
  }
  open(batchId: string, navigationIntent: number): Promise<BulkProgress> {
    if (!Number.isSafeInteger(navigationIntent) || navigationIntent < 0 || navigationIntent > this.navigation) failure('IPC_PAYLOAD_INVALID');
    return this.run(this.create(batchId, navigationIntent));
  }
  /** Caller first reconciles native owner + saved session + publication journal.
   * Recovery never grants a new navigation intent or silently restores a file
   * the user may already have closed. A missing journal is not guessed as -1. */
  recover(checkpoint: BulkPublicationCheckpoint): Promise<BulkProgress> {
    return this.run(this.create(checkpoint.batchId, null, checkpoint));
  }
  private run(batch: Batch): Promise<BulkProgress> {
    if (!batch.running) batch.running = Promise.resolve().then(() => this.drain(batch)).finally(() => { batch.running = null;this.options.settled?.(batch.id); });
    return batch.running;
  }
  private update(batch: Batch, progress: BulkProgress): BulkProgress {
    if (progress.batchId !== batch.id) failure('IPC_PAYLOAD_INVALID');
    batch.progress = mergeBulkProgress(batch.progress, progress);
    if (batch.published >= batch.progress.nextSegmentIndex) failure('BULK_PUBLICATION_RECOVERY');
    return this.reportProgress(batch, batch.progress);
  }
  private reportProgress(batch: Batch, progress: BulkProgress): BulkProgress {
    this.options.progress?.(structuredClone(progress), batch.published);
    return progress;
  }
  private async query(batch: Batch): Promise<BulkProgress> { if(batch.retired&&batch.progress)return batch.progress;return this.update(batch, await this.options.native.getState(batch.id)); }
  private checkedSegment(batch: Batch, segment: BulkSegment, index: number): BulkSegment {
    if (!validateBulk('bulkSegment', segment) || segment.batchId !== batch.id || segment.segmentIndex !== index
      || segment.totalInputs !== batch.progress?.totalInputs) failure('IPC_PAYLOAD_INVALID');
    return structuredClone(segment);
  }
  private checkOwners(segment: BulkSegment): void {
    const state = this.options.store.getSnapshot();
    for (const row of segment.successes) {
      const old = documentEntry(state, row.document.id);
      if (old && (old.kind !== row.document.kind || (old.fileRef !== null
        && (old.registrationId !== row.document.registrationId || old.fileRef !== row.document.fileRef)))) failure('BULK_OWNER_CONFLICT');
    }
  }
  private registration(segment: BulkSegment): RegistrationBatch {
    // Ownership can change while ACK is in flight. Only allocate Store rows here.
    this.checkOwners(segment);
    return { successes: segment.successes.map(row => ({ inputIndex: row.inputIndex, document: { ...row.document,
      language: row.document.language as import('../domain/file-types').CodeLanguage | null } })), failures: segment.failures };
  }
  private persist(batch: Batch): void {
    if (!batch.needsPersistence) return;
    // Every accepted prefix needs a legal session, including ACK->cancel and
    // recovery without an intent. Fill only a missing selection; a newer actual
    // selection always wins. This fallback grants no final-navigation intent.
    const current=this.options.store.getSnapshot();
    if (current.activeDocumentId === null && current.documents.length) {
      const fallback=batch.lastSuccess&&documentEntry(current,batch.lastSuccess)?batch.lastSuccess
        :current.order.pinnedIds[0]??current.order.readingIds[0]??current.documents[0].id;
      // A single segment can also be the final selection. Prefixes, recovery
      // and cancelled opens only fill the required session selection.
      const promoteOnReady = batch.progress?.status === 'completed' && !batch.cancelRequested
        && batch.intent === this.navigation && fallback === batch.lastSuccess;
      this.dispatch({ type: 'ACTIVATE', documentId: fallback, at: (this.options.now ?? Date.now)(),
        sidebarOnReady: promoteOnReady ? 'promote' : undefined });
      if (batch.progress?.status === 'completed') batch.activated = true;
    }
    const state = this.options.store.getSnapshot();
    if (state.documents.length && state.activeDocumentId === null) failure('BULK_SESSION_ACTIVE_REQUIRED');
    this.options.session.updateLazy(() => sessionContent(state), 'immediate');
    batch.needsPersistence = false;
  }
  private publish(batch: Batch, segment: BulkSegment): void {
    if (batch.published >= segment.segmentIndex) return;
    if (segment.segmentIndex !== batch.published + 1 || segment.segmentIndex >= batch.progress!.nextSegmentIndex) failure('BULK_PUBLICATION_RECOVERY');
    const registered = this.registration(segment), before = this.options.store.getSnapshot(); let returned = false;
    try {
      this.dispatch({ type: 'REGISTER_BATCH', batch: registered, at: (this.options.now ?? Date.now)(), activate: false });
      returned = true;
    } finally {
      // Actual DocumentStore assigns state before notifying listeners. A thrown
      // listener must not make retry re-apply an already committed segment.
      if (returned || this.options.store.getSnapshot() !== before) {
        batch.published = segment.segmentIndex; batch.ack = null; batch.pending = null;
        batch.lastSuccess = [...segment.successes].sort((a,b) => a.inputIndex-b.inputIndex).at(-1)?.document.id ?? batch.lastSuccess;
        batch.needsPersistence = true; this.emitCheckpoint(batch);
      }
    }
    this.persist(batch);
    this.options.published?.(segment,batch.progress!);
  }
  private async publishAcknowledged(batch: Batch): Promise<void> {
    while (batch.progress && batch.published + 1 < batch.progress.nextSegmentIndex) {
      const index = batch.published + 1;
      const segment = batch.pending?.segmentIndex === index ? batch.pending
        : this.checkedSegment(batch, await this.options.native.getSegment(batch.id, index), index);
      // cancel() and the running pump may both await the same cached segment.
      if (batch.published >= index) continue;
      this.publish(batch, segment);
    }
    this.persist(batch);
  }
  private wakeBusy(batch:Batch):void {const waiting=batch.busyWait;if(waiting){batch.busyWait=null;clearTimeout(waiting.timer);waiting.wake();}}
  private waitBusy(batch:Batch,delay:number,terminal=false):Promise<void>{
    if(batch.cancelRequested&&!terminal||this.disposed)return Promise.resolve();
    return new Promise(resolve=>{const timer=setTimeout(()=>{batch.busyWait=null;resolve();},delay);batch.busyWait={timer,wake:resolve};});
  }
  private async pull(batch:Batch,index:number):Promise<BulkSegment|null>{
    for(let attempt=0;attempt<24;attempt++){
      if(this.disposed)failure('CANCELLED');
      if(batch.cancelRequested)return null;
      try{return this.checkedSegment(batch,await this.options.native.getSegment(batch.id,index),index);}
      catch(cause){
        if((await this.query(batch)).status!=='active'||batch.cancelRequested)return null;
        if(!(cause instanceof ReaderFailure)||cause.error.code!=='BATCH_BUSY')throw cause;
        // Native has a single shared registration worker. Backpressure is not a
        // file failure. Retain batch/index/operation; a bounded sleeping retry
        // avoids depending on another Finder event or spinning the WK thread.
        if(attempt===23)throw new ReaderFailure(readerError('BATCH_BUSY','bulk-pull',{retryable:true}));
        await this.waitBusy(batch,Math.min(20*2**Math.min(attempt,4),250));
      }
    }
    return null;
  }
  dispose():void {this.disposed=true;for(const batch of this.batches.values())this.wakeBusy(batch);}
  private async retire(batch:Batch):Promise<void>{
    if(!this.options.retire||batch.retired)return;
    const module=await(this.retirementModule??=import('./bulk-retirement').catch(cause=>{this.retirementModule=null;throw cause;}));
    await module.retirePublishedBatch(batch,this.options,{checkpoint:()=>this.emitCheckpoint(batch),disposed:()=>this.disposed,wait:()=>this.waitBusy(batch,250,true)});
  }
  isRetired(batchId:string):boolean{return this.batches.get(batchId)?.retired===true;}
  canForgetRetired(batchId:string):boolean{const batch=this.batches.get(batchId);return !!batch?.retired&&!batch.running&&!batch.cancelling;}
  private async drain(batch: Batch): Promise<BulkProgress> {
    if(batch.retirement){batch.progress=structuredClone(batch.retirement.progress);await this.retire(batch);return batch.progress;}
    let first = true;
    let acknowledged: BulkProgress | undefined;
    while (true) {
      if(this.disposed)failure('CANCELLED');
      await this.options.beforeStep?.();
      // A confirmed ACK supplies the next cursor. Keep the post-publication
      // observation after yielding. A rejected pull still queries native state
      // (including cancellation or expiry while the UI had control).
      const progress: BulkProgress = acknowledged && !batch.cancelRequested
        ? this.reportProgress(batch, acknowledged) : await this.query(batch);
      acknowledged = undefined;
      if (first && batch.fresh && progress.nextSegmentIndex > 0) failure('BULK_PUBLICATION_CHECKPOINT_REQUIRED');
      first = false; batch.fresh = false;
      await this.publishAcknowledged(batch);
      if (progress.status !== 'active') {
        batch.pending = null;
        // A completed picker can start the reader as soon as its ACK is
        // published. Wait for the selected document to persist before retirement.
        let needsFlush = progress.status === 'completed' && progress.origin === 'picker';
        if (!needsFlush) await this.options.session.flush();
        if (progress.status === 'completed' && !batch.cancelRequested && !batch.activated && batch.intent !== null
          && batch.intent === this.navigation && batch.lastSuccess && documentEntry(this.options.store.getSnapshot(), batch.lastSuccess)) {
          batch.activated = true;
          batch.needsPersistence = true;
          this.dispatch({ type: 'ACTIVATE', documentId: batch.lastSuccess, at: (this.options.now ?? Date.now)(), sidebarOnReady: 'promote' });
          this.persist(batch);
          needsFlush = true;
        }
        if (needsFlush) await this.options.session.flush();
        await this.retire(batch);return batch.progress!;
      }
      if (batch.cancelRequested) { await this.cancel(batch.id); continue; }
      const index = progress.nextSegmentIndex;
      batch.pending ??= await this.pull(batch,index);
      if(this.disposed)failure('CANCELLED');
      if(!batch.pending)continue;
      if (batch.cancelRequested || batch.progress?.status !== 'active') continue;
      this.checkOwners(batch.pending);
      if (batch.ack && batch.ack.segmentIndex !== index) failure('BULK_OPERATION_CHECKPOINT_REQUIRED');
      batch.ack ??= { batchId: batch.id, segmentIndex: index, operationId: (this.options.operationId ?? (() => crypto.randomUUID()))() };
      this.emitCheckpoint(batch); // Before sending any mutating command.
      try { acknowledged = this.update(batch, await this.options.native.ack(batch.ack)); }
      catch (cause) {
        await this.query(batch); // If query also fails, context/operation remain.
        if (batch.progress!.nextSegmentIndex <= index && batch.progress!.status === 'active') throw cause;
      }
      await this.publishAcknowledged(batch);
      await (this.options.yieldToUI ?? (() => Promise.resolve()))();
    }
  }
  cancel(batchId: string, closeRequestId?: string): Promise<BulkProgress> {
    const batch = this.batches.get(batchId); if (!batch) failure('BULK_PUBLICATION_CHECKPOINT_REQUIRED');
    batch.cancelRequested = true;this.wakeBusy(batch);
    if (!batch.cancelling) batch.cancelling = Promise.resolve().then(async () => {
      if (!batch.cancellation) {
        batch.cancellation = { batchId, operationId: (this.options.operationId ?? (() => crypto.randomUUID()))() };
        batch.cancellationClose = closeRequestId;
      }
      this.emitCheckpoint(batch);
      try { this.update(batch, await this.options.native.cancel(batch.cancellation, batch.cancellationClose)); }
      catch (cause) { if ((await this.query(batch)).status === 'active') throw cause; }
      await this.publishAcknowledged(batch); await this.options.session.flush();
      if (batch.progress!.status !== 'active') batch.pending = null;
      await this.retire(batch);
      return batch.progress!;
    }).finally(() => { batch.cancelling = null;this.options.settled?.(batch.id); });
    return batch.cancelling;
  }
  forgetAfterOwnerResync(batchId: string): void {
    const batch = this.batches.get(batchId);
    if (batch?.running || batch?.cancelling || batch?.needsPersistence) failure('BULK_PUBLICATION_RECOVERY');
    this.batches.delete(batchId);
  }
}
