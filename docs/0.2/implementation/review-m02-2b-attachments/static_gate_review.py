#!/usr/bin/env python3
"""Static checks against the same frozen source archive used by native tests."""
from pathlib import Path
import json
import re
import subprocess
import tarfile
import tempfile

OUT=Path(__file__).resolve().parent
with tarfile.open(OUT/'frozen-native-sources.tar.gz') as archive:
    files={item.name:archive.extractfile(item).read() for item in archive.getmembers() if item.isfile()}
text=lambda path:files[path].decode()
main=text('src-tauri/src/main.rs');build=text('src-tauri/build.rs');native=text('src-tauri/src/native02.rs')
config=json.loads(files['src-tauri/tauri.conf.json']);cap=json.loads(files['src-tauri/capabilities/main.json']);types=json.loads(files['src/domain/file-types.json'])
product=re.search(r'tauri::generate_handler!\[(.*?)\]\s*\n\s*\}',main,re.S).group(1)
commands=[match.split('::')[-1] for match in re.findall(r'^\s*([a-zA-Z_]\w*(?:::\w+)*)\s*,?\s*$',product,re.M)]
declared=re.findall(r'"([a-z_]+)"',re.search(r'let mut commands = vec!\[(.*?)\];',build,re.S).group(1))
declared+=re.findall(r'"([a-z_]+)"',re.search(r'const PRODUCT_TEXT:.*?=\s*&\[(.*?)\];',build,re.S).group(1))
assert len(commands)==32 and len(set(commands))==32
assert set(commands)==set(declared)
expected={'allow-'+command.replace('_','-') for command in commands}|{'core:event:allow-listen','core:event:allow-unlisten'}
assert set(cap['permissions'])==expected and len(cap['permissions'])==len(expected)
assert cap['webviews']==['main'] and 'remote' not in cap
assert config['app']['security']['capabilities']==['main']
assert config['build']['frontendDist']=='../dist' and not config['app'].get('withGlobalTauri',False)
assert all('native_test' not in command and 'preflight' not in command for command in commands)
assert '#[cfg(not(feature = "native-test"))]\n    let builder = builder.invoke_handler(product_handler![]);' in main
assert '#[cfg(feature = "native-test")]\n    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());' in main
assert '#[cfg(all(feature = "native-test", target_os = "macos"))]' in native
for name in ['native_test_register','native_test_request_close','native_test_focus','preflight_samples']:
    pos=main.index('fn '+name+'(')
    assert '#[cfg(feature = "native-test")]' in main[max(0,pos-110):pos]
assert 'PredefinedMenuItem::undo' not in main and 'PredefinedMenuItem::redo' not in main and 'PredefinedMenuItem::quit' not in main
assert all(f'"{command}"' in main for command in ['save','undo','redo','quit'])
assert 'install_native_close_gate(app.handle())' in main and 'applicationShouldTerminate:' in main
assert 'cfg!(feature = "native-02")' not in main[main.index('fn is_preflight'):main.index('fn request_close')].split('#[cfg(not(feature = "native-test"))]')[1]
associations=config['bundle']['fileAssociations'];extensions=[extension for entry in associations for extension in entry['ext']]
assert len(extensions)==len(set(extensions))
assert set(extensions)=={extension for entry in types for extension in entry['extensions']}|{'env','gitignore'}
assert all(entry['role']==('Viewer' if 'pdf' in entry['ext'] else 'Editor') and entry['rank']=='Alternate' for entry in associations)
assert all(not ('*' in entry['ext'] or 'public.data' in entry.get('contentTypes',[])) for entry in associations)

# Exercise original bookkeeping bodies with a minimal AppHandle transport. This
# does not simulate AppKit event dispatch, permissions or application termination.
def function(name):
    start=main.index('fn '+name+'(')
    end=main.index('\n}\n',start)+3
    return main[start:end].replace('tauri::AppHandle','AppHandle')
struct=main[main.index('#[derive(Default)]\nstruct CloseGate'):main.index('\nfn is_preflight')]
harness=r'''
use std::sync::{Arc,Mutex,atomic::{AtomicBool,AtomicUsize,Ordering}};
type ReaderError=String;
fn failure(code:String,_:&str)->ReaderError{code}
#[derive(Default)]struct State{gate:CloseGate,events:Mutex<Vec<String>>,exits:AtomicUsize}
#[derive(Clone,Default)]struct AppHandle(Arc<State>);
impl AppHandle{
 fn state<T>(&self)->&CloseGate {let _=std::marker::PhantomData::<T>;&self.0.gate}
 fn emit_to(&self,window:&str,event:&str,payload:String)->Result<(),()> {assert_eq!(window,"main");assert_eq!(event,"fast-file:close-requested");self.0.events.lock().unwrap().push(payload);Ok(())}
 fn exit(&self,code:i32){assert_eq!(code,0);self.0.exits.fetch_add(1,Ordering::SeqCst);}
}
mod uuid{pub struct Uuid(usize);impl Uuid{pub fn new_v4()->Self{static NEXT:super::AtomicUsize=super::AtomicUsize::new(1);Self(NEXT.fetch_add(1,super::Ordering::SeqCst))}}impl std::fmt::Display for Uuid{fn fmt(&self,f:&mut std::fmt::Formatter)->std::fmt::Result{write!(f,"request-{}",self.0)}}}
'''+struct+function('request_close')+function('finish_close')+r'''
fn main(){
 let app=AppHandle::default();request_close(&app);request_close(&app);
 let requests=app.0.events.lock().unwrap().clone();assert_eq!(requests.len(),2);assert_eq!(requests[0],requests[1]);
 assert!(!app.0.gate.allowed.load(Ordering::SeqCst));
 assert_eq!(finish_close(app.clone(),"forged".into(),true),Err("TOKEN_EXPIRED".into()));
 assert_eq!(*app.0.gate.pending.lock().unwrap(),Some(requests[0].clone()));
 finish_close(app.clone(),requests[0].clone(),false).unwrap();
 assert!(app.0.gate.pending.lock().unwrap().is_none());assert_eq!(app.0.exits.load(Ordering::SeqCst),0);
 request_close(&app);let next=app.0.gate.pending.lock().unwrap().clone().unwrap();assert_ne!(next,requests[0]);
 finish_close(app.clone(),next.clone(),true).unwrap();assert!(app.0.gate.allowed.load(Ordering::SeqCst));assert_eq!(app.0.exits.load(Ordering::SeqCst),1);
 assert_eq!(finish_close(app.clone(),next,true),Err("TOKEN_EXPIRED".into()));assert_eq!(app.0.exits.load(Ordering::SeqCst),1);
 println!("Extracted CloseGate bodies: repeated request, stale ID, cancel, renewed request, confirmed exit and duplicate finish passed.");
}
'''
with tempfile.TemporaryDirectory(prefix='ff-m2b-close-review-') as folder:
    folder=Path(folder);source=folder/'close.rs';binary=folder/'close-test';source.write_text(harness)
    subprocess.run(['/Users/newmac/.cargo/bin/rustc','--edition=2021',str(source),'-o',str(binary)],check=True,timeout=30)
    subprocess.run([str(binary)],check=True,timeout=10)
result={'frozenScope':str(OUT/'native-fingerprints.json'),'productHandlerCommands':commands,'productCommandsCount':len(commands),
        'mainPermissions':len(expected),'onlyLocalMain':True,'nativeTestGatesStaticCheck':'passed',
        'formalApiPresence':'expected: all 15 new product APIs remain in default handler and permissions',
        'menus':'custom save/undo/redo/quit emit single intents; no AppKit history/quit predefined items',
        'closeGateExtractedBodyCheck':'passed with substituted transport; actual Cocoa/OS callback unverified',
        'associations':{'extensionTags':len(extensions),'rolesAndAlternateRank':'passed','extraTags':['env','gitignore'],
                        'limitation':'extension tags do not provide exact README/LICENSE associations; actual Finder/Dock unverified'},
        'runtimeScope':'No Tauri app, native-test driver, port, fullscreen transition or installed IPC invoked by this review.'}
(OUT/'static-gates.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps(result,indent=2))
