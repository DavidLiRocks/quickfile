import {invoke} from '@tauri-apps/api/core';
(async()=>{
  let allowed=false,reason='';
  try {await invoke('list_pending_open_events');allowed=true;}catch(error){reason=String(error);}
  window.parent.postMessage({protocol:'product-ipc-probe',allowed,reason},'*');
})();
