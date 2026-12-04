import type {BulkProgress} from './contracts/v03-bulk';
import type {DocumentEntry} from './domain/document';
/** Read-only callbacks; no action, input, file registration or plan execution. */
export interface PerformanceObservation {
  dispose?():void;
  ready():void;
  bulk(progress:BulkProgress,publishedThrough:number):void;
  body(entry:DocumentEntry,generation:number):void;
  failed(documentId:string,generation:number,code:string):void;
}
