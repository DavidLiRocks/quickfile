import {invoke} from '@tauri-apps/api/core';
await invoke('show_main_window',{theme:'light'});
const enabled=(await invoke<{enabled:boolean}>('performance_observer_state')).enabled;
await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
if(enabled)await invoke('record_performance_observation',{observation:{event:'app-ready',data:{control:'minimal-WK-HTML-no-reader/editor/catalogs/assets',visible:document.visibilityState==='visible',focused:document.hasFocus(),openEnabled:false}}});
