import {expect,test,vi} from 'vitest';
import {SessionCoordinator,type SessionWriter} from '../../src/session/coordinator';
import {sessionContent} from '../../src/session/snapshot';
import {deferred,register,ticks} from '../domain/helpers';
test('final bulk flush drains a newer ACK-published snapshot after an older in-flight reference snapshot is rejected',async()=>{
 const old=deferred<{committedRevision:number}>(),save=vi.fn<SessionWriter['save']>().mockImplementationOnce(()=>old.promise).mockImplementation(async snapshot=>({committedRevision:snapshot.revision})),errors:string[]=[];
 const channel=new SessionCoordinator({writer:{save},onError:error=>errors.push(error.code)});
 channel.updateLazy(()=>sessionContent(register(['A'])));await ticks();
 channel.updateLazy(()=>sessionContent(register(['A','B'])));const flush=channel.flush();old.reject(new Error('DOCUMENT_NOT_REGISTERED: older unACKed null reference'));
 await expect(flush).resolves.toBeUndefined();expect(save.mock.calls.map(([row])=>row.revision)).toEqual([1,2]);expect(save.mock.calls[1][0].documents.map(row=>row.id)).toEqual(['A','B']);expect(channel.committedRevision).toBe(2);expect(channel.hasPendingChanges).toBe(false);expect(errors).toEqual([]);
});
test('current snapshot failure remains visible and pending; explicit flush does not spin retry same revision',async()=>{
 const old=deferred<{committedRevision:number}>(),save=vi.fn<SessionWriter['save']>().mockImplementation(()=>old.promise),channel=new SessionCoordinator({writer:{save}});
 channel.updateLazy(()=>sessionContent(register(['A'])));await ticks();const flush=channel.flush();old.reject(new Error('real disk unavailable'));
 await expect(flush).rejects.toMatchObject({error:{code:'SESSION_WRITE_FAILED'}});await ticks();expect(save).toHaveBeenCalledOnce();expect(channel.hasPendingChanges).toBe(true);expect(channel.committedRevision).toBe(0);
});
test('newer snapshot failing after superseded failure is not suppressed',async()=>{
 const old=deferred<{committedRevision:number}>(),save=vi.fn<SessionWriter['save']>().mockImplementationOnce(()=>old.promise).mockRejectedValueOnce(new Error('real current disk failure')),channel=new SessionCoordinator({writer:{save}});
 channel.updateLazy(()=>sessionContent(register(['A'])));await ticks();channel.updateLazy(()=>sessionContent(register(['A','B'])));const flush=channel.flush();old.reject(new Error('old snapshot rejected'));
 await expect(flush).rejects.toMatchObject({error:{code:'SESSION_WRITE_FAILED'}});expect(save).toHaveBeenCalledTimes(2);expect(channel.hasPendingChanges).toBe(true);expect(channel.committedRevision).toBe(0);
});
test('actual DocumentStore publication plus concurrent final flushes both observe only the newer committed state',async()=>{
 const {DocumentStore}=await import('../../src/app/document-store');const store=new DocumentStore(register(['A']));
 const old=deferred<{committedRevision:number}>(),save=vi.fn<SessionWriter['save']>().mockImplementationOnce(()=>old.promise).mockImplementation(async snapshot=>({committedRevision:snapshot.revision}));const channel=new SessionCoordinator({writer:{save}});
 const publish=()=>{const accepted=store.getSnapshot();channel.updateLazy(()=>sessionContent(accepted));};publish();await ticks();
 store.dispatch({type:'REGISTER_BATCH',at:200,batch:{failures:[],successes:[{inputIndex:0,document:{id:'B',fileRef:'ref-B',kind:'markdown',displayName:'B.md',displayPath:'/sample/B.md'}}]}});publish();
 const first=channel.flush(),second=channel.flush();old.reject(new Error('Older reference state rejected after native ACK'));
 await Promise.all([first,second]);expect(save.mock.calls.map(([row])=>row.revision)).toEqual([1,2]);expect(save.mock.calls[1][0].activeDocumentId).toBe('B');expect(save.mock.calls[1][0].documents.map(row=>row.id)).toEqual(store.getSnapshot().documents.map(row=>row.id));expect(channel.hasPendingChanges).toBe(false);
});
