import {ReaderFailure,readerError} from '../domain/errors';
import {sessionContent} from '../session/snapshot';
import type {BulkOpenOptions} from './bulk-open-coordinator';
import type {BulkProgress} from '../contracts/v03-bulk';
import type {RetireOpenBatch} from '../native/bulk-retirement';
export interface RetirementBatch {id:string;published:number;progress:BulkProgress|null;retirement?:{request:RetireOpenBatch;progress:BulkProgress};retired:boolean}
interface RetirementPorts {checkpoint():void;disposed():boolean;wait():Promise<void>}
function failure(code:string):never{throw new ReaderFailure(readerError(code,'bulk-open'));}
// Loaded only once an ACK prefix is published and session.flush has completed.
// A failed import leaves the native receipt and publication checkpoint intact.
export async function retirePublishedBatch(batch:RetirementBatch,options:BulkOpenOptions,ports:RetirementPorts):Promise<void>{
    if(ports.disposed())failure('CANCELLED');
    if(!options.retire||batch.retired)return;
    if(!batch.retirement){
      // A restored revision predates this process. Without a published
      // segment there may be no native commit proving the current bindings.
      if(batch.published < 0 || !options.session.committedRevision){
        options.session.updateLazy(()=>sessionContent(options.store.getSnapshot()),'immediate');
        await options.session.flush();
      }
      if(ports.disposed())failure('CANCELLED');
      const revision=options.session.committedRevision;
      if(!revision||!batch.progress||batch.progress.status==='active'||batch.published+1!==batch.progress.nextSegmentIndex)failure('BULK_SESSION_UNCOMMITTED');
      batch.retirement={request:{batchId:batch.id,operationId:(options.operationId??(()=>crypto.randomUUID()))(),publishedThrough:batch.published,committedRevision:revision},progress:structuredClone(batch.progress)};
      ports.checkpoint();
    }
    for(let attempt=0;attempt<24;attempt++){
      if(ports.disposed())failure('CANCELLED');
      try{await options.retire(batch.retirement.request);batch.retired=true;return;}
      catch(cause){
        // Only a journal created after successful publication+flush may resolve
        // an uncertain retire by the disappearance of its own native receipt.
        try{await options.native.getState(batch.id);}catch(query){if(query instanceof ReaderFailure&&query.error.code==='BATCH_UNKNOWN'){batch.retired=true;return;}}
        if(!(cause instanceof ReaderFailure)||cause.error.code!=='BATCH_BUSY'||attempt===23)throw cause;
        await ports.wait();
      }
    }
  }
