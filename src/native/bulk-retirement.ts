import type {Invoke} from './client';
import {nativeFailure} from './client';
import {validateBulk} from '../contracts/v03-bulk';
export interface RetireOpenBatch {batchId:string;operationId:string;publishedThrough:number;committedRevision:number}
export interface RetireReply {batchId:string;operationId:string;retired:true}
export function validRetirement(value:RetireOpenBatch):boolean{
 return validateBulk('cancelBatch',{batchId:value.batchId,operationId:value.operationId})&&Number.isSafeInteger(value.publishedThrough)&&value.publishedThrough>=-1&&value.publishedThrough<40&&Number.isSafeInteger(value.committedRevision)&&value.committedRevision>0;
}
export async function retireOpenBatch(call:Invoke,request:RetireOpenBatch):Promise<RetireReply>{
 try{
 if(!validRetirement(request))throw nativeFailure('IPC_PAYLOAD_INVALID','bulk-retire');
 const result=await call<RetireReply>('retire_open_batch',{request});
 if(!result||result.batchId!==request.batchId||result.operationId!==request.operationId||result.retired!==true)throw nativeFailure('IPC_PAYLOAD_INVALID','bulk-retire');
 return result;
 }catch(cause){throw nativeFailure(cause,'bulk-retire');}
}
