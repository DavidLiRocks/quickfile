import {beforeEach,afterEach,expect,test,vi} from 'vitest';
import type {AppController} from '../../src/app/controller';
import {SettingsService} from '../../src/settings/service';
import {DEFAULT_SETTINGS} from '../../src/contracts/v03';
import {flushSettingsForExit,type SettingsExitChoice} from '../../src/settings/exit';
const loading={count:0,gate:Promise.resolve(),choose:vi.fn(async():Promise<SettingsExitChoice>=>'cancel'),fail:false};
let Controller:typeof AppController;
function gate(){let release!:()=>void;const promise=new Promise<void>(resolve=>{release=resolve;});return{promise,release};}
type Access={chooseSettingsExit(id:string,epoch:number):Promise<SettingsExitChoice>;settingsExit?:unknown;closeEpoch:number;closeRequestId:string;};
function harness(){
 let fail=false;const writes:unknown[]=[];
 const settings=new SettingsService({read:async()=>({value:DEFAULT_SETTINGS,writable:true,diagnostics:[]}),write:async request=>{writes.push(request);if(fail)throw Error('disk unavailable');return{...request.value,revision:request.expectedRevision+1};}},{value:DEFAULT_SETTINGS,writable:true,diagnostics:[]});
 const app=Object.assign(Object.create(Controller.prototype),{closing:true,closeRequestId:'close-a',closeEpoch:1,options:{},cleanups:[],host:{dispose:async()=>{}},shell:{stopSearch(){},dispose(){}},editing:{dialogs:{pending:false},session:{},workspace:{editor:{}}},stopBulk:async()=>{}})as AppController;
 const access=app as unknown as Access;
 return{app,access,settings,writes,fail:()=>{fail=true;},choose:()=>access.chooseSettingsExit('close-a',1)};
}
beforeEach(async()=>{vi.resetModules();loading.count=0;loading.gate=Promise.resolve();loading.fail=false;loading.choose=vi.fn(async()=> 'cancel');
 vi.doMock('../../src/app/settings-exit-choice',async()=>{loading.count++;await loading.gate;if(loading.fail)throw Error('chunk unavailable');return{chooseSettingsExit:loading.choose};});
 Controller=(await import('../../src/app/controller')).AppController;
 vi.stubGlobal('document',{querySelector:()=>null});
});
afterEach(()=>{vi.doUnmock('../../src/app/settings-exit-choice');vi.unstubAllGlobals();});
test('empty/default construction and real saved settings exit never request decision module',async()=>{
 const h=harness();expect(loading.count).toBe(0);await expect(flushSettingsForExit(h.settings,h.choose)).resolves.toBe('continue');expect(loading.count).toBe(0);expect(loading.choose).not.toHaveBeenCalled();
});
test('actual failed settings write waits first chunk; duplicate same-close choice shares one Promise/modal and cancel retains intent',async()=>{
 const h=harness(),held=gate();h.fail();h.settings.setTheme('dark');await h.settings.flush();loading.gate=held.promise;
 const first=h.choose(),second=h.choose();expect(second).toBe(first);await vi.waitFor(()=>expect(loading.count).toBe(1));expect(loading.choose).not.toHaveBeenCalled();held.release();await expect(first).resolves.toBe('cancel');expect(loading.choose).toHaveBeenCalledOnce();expect(h.settings.snapshot().desired.theme).toBe('dark');expect(h.settings.snapshot().status).not.toBe('saved');expect(h.access.settingsExit).toBeUndefined();
});
test('chunk failure rejects rather than returning cancel/session/quit authorization; explicit original-context retry keeps pending settings',async()=>{
 const h=harness();h.fail();h.settings.setTheme('dark');await h.settings.flush();loading.fail=true;await expect(h.choose()).rejects.toMatchObject({cause:{message:'chunk unavailable'}});expect(h.access.settingsExit).toBeUndefined();expect(loading.choose).not.toHaveBeenCalled();expect(h.settings.snapshot().status).not.toBe('saved');
 vi.doMock('../../src/app/settings-exit-choice',async()=>({chooseSettingsExit:loading.choose}));await expect(h.choose()).resolves.toBe('cancel');expect(loading.choose).toHaveBeenCalledOnce();expect(h.settings.get().theme).toBe('dark');
});
test.each(['settings-modal','document-modal','other-modal']as const)('new %s during import blocks late dialog display',async kind=>{
 const h=harness(),held=gate();loading.gate=held.promise;const result=h.choose(),rejected=expect(result).rejects.toMatchObject({name:'AbortError'});await vi.waitFor(()=>expect(loading.count).toBe(1));
 if(kind==='settings-modal')Object.assign(h.app,{settingsDialog:{isOpen:true}});if(kind==='document-modal')Object.assign(h.app,{editing:{dialogs:{pending:true}}});if(kind==='other-modal')vi.stubGlobal('document',{querySelector:()=>({open:true})});
 held.release();await rejected;expect(loading.choose).not.toHaveBeenCalled();expect(h.access.settingsExit).toBeUndefined();
});
test('new close attempt invalidates old pending load before any dialog permission',async()=>{
 const h=harness(),held=gate();loading.gate=held.promise;const old=h.choose(),rejected=expect(old).rejects.toMatchObject({name:'AbortError'});h.access.closeRequestId='close-b';h.access.closeEpoch=2;
 held.release();await rejected;expect(loading.choose).not.toHaveBeenCalled();expect(h.access.settingsExit).toBeUndefined();
});
test('real Controller dispose entry invalidates load synchronously and prevents late modal creation',async()=>{
 const h=harness(),held=gate();loading.gate=held.promise;const pending=h.choose(),rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});await vi.waitFor(()=>expect(loading.count).toBe(1));
 await h.app.dispose();expect(h.access.settingsExit).toBeUndefined();held.release();await rejected;expect(loading.choose).not.toHaveBeenCalled();
});
test('choice completed after a superseding close epoch cannot grant settings-session-only continuation',async()=>{
 const h=harness();let select!:(value:SettingsExitChoice)=>void;loading.choose=vi.fn(()=>new Promise<SettingsExitChoice>(resolve=>{select=resolve;}));const pending=h.choose(),rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});await vi.waitFor(()=>expect(loading.choose).toHaveBeenCalledOnce());h.access.closeEpoch++;select('session');await rejected;expect(h.access.settingsExit).toBeUndefined();
});
test('a new modal before the loaded choice resolves prevents stale session-only continuation',async()=>{
 const h=harness();let select!:(value:SettingsExitChoice)=>void;loading.choose=vi.fn(()=>new Promise<SettingsExitChoice>(resolve=>{select=resolve;}));const pending=h.choose(),rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});
 await vi.waitFor(()=>expect(loading.choose).toHaveBeenCalledOnce());vi.stubGlobal('document',{querySelector:()=>({open:true})});select('session');await rejected;expect(h.access.settingsExit).toBeUndefined();
});
