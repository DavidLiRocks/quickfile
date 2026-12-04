import {expect,test,vi} from 'vitest';
import {retireOpenBatch} from '../../src/native/bulk-retirement';
import type {Invoke} from '../../src/native/client';
const request={batchId:'00000000-0000-4000-8000-000000000001',operationId:'00000000-0000-4000-8000-000000000002',publishedThrough:0,committedRevision:7};
test('retire port sends only lifecycle IDs/prefix/revision and validates exact acknowledgement',async()=>{
 const call=vi.fn(async()=>({...request,retired:true}));await expect(retireOpenBatch(call as Invoke,request)).resolves.toMatchObject({batchId:request.batchId,operationId:request.operationId,retired:true});expect(call).toHaveBeenCalledWith('retire_open_batch',{request});
 await expect(retireOpenBatch((async()=>({...request,batchId:request.operationId,retired:true}))as Invoke,request)).rejects.toMatchObject({error:{code:'IPC_PAYLOAD_INVALID'}});
});
test('retire transport normalizes native busy so cancelled worker retirement can wait boundedly',async()=>{
 await expect(retireOpenBatch((async()=>{throw 'BATCH_BUSY';})as Invoke,request)).rejects.toMatchObject({error:{code:'BATCH_BUSY'}});
});
test.each([{...request,committedRevision:0},{...request,publishedThrough:40},{...request,operationId:'forged'}])('invalid retire request never reaches native',async value=>{
 const call=vi.fn();await expect(retireOpenBatch(call as Invoke,value)).rejects.toMatchObject({error:{code:'IPC_PAYLOAD_INVALID'}});expect(call).not.toHaveBeenCalled();
});
