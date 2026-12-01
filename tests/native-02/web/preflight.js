/* global window, document, crypto, navigator */
/* This is a trusted app bridge fixture. User document scripts are never loaded. */
const invoke = (...args) => window.__TAURI__.core.invoke(...args);
const status = document.querySelector('#status');
const frame = document.querySelector('iframe');
const token = crypto.randomUUID(), generation = 1, nonce = crypto.randomUUID();
const records = [], handled = new Set(), documents = new Map();
let bridgeReady = false, bridgeHasTauri, frameFocused = false, rejected = 0, escapeCount = 0, drainTask, drainRequested = false;
const report = () => { status.textContent = JSON.stringify({records, documents:[...documents.values()], bridgeReady, rejected, escapeCount}, null, 2); };
const fullscreen = async enabled => {
  const result = await invoke('set_reader_fullscreen', {operationId:crypto.randomUUID(), fullscreen:enabled});
  if (result.confirmed) document.body.classList.toggle('reader-fullscreen', result.actual);
  return result;
};
window.addEventListener('message', event => {
  const m = event.data;
  if (event.source !== frame.contentWindow || !m || Object.keys(m).sort().join(',') !== (m.action === 'READY' ? 'action,generation,hasTauri,protocol,token' : 'action,generation,protocol,token') || m.protocol !== 'fast-file-native02' || m.token !== token || m.generation !== generation || !['READY','EXIT_FULLSCREEN','FOCUSED'].includes(m.action)) { rejected++; return; }
  if (m.action === 'READY') { bridgeReady = true; bridgeHasTauri = m.hasTauri; }
  if (m.action === 'FOCUSED') frameFocused = true;
  if (m.action === 'EXIT_FULLSCREEN') { escapeCount++; fullscreen(false).then(report, error => { status.textContent = String(error); }); }
  report();
});
// The only script is application-owned; content is fixed passive HTML.
frame.srcdoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'"></head><body><h1>原生全屏与 Escape</h1><button id="focus">点击聚焦 HTML，再按 Escape</button><p>iframe 没有 Tauri。只发送固定退出意图。</p><script nonce="${nonce}" src="tauri://localhost/bridge.js" data-token="${token}" data-generation="${generation}"></script></body></html>`;
async function drain() {
  if (drainTask) { drainRequested = true; return drainTask; }
  drainTask = (async () => {
    let pending;
    do {
    drainRequested = false;
    pending = await invoke('list_pending_open_events');
    for (const event of pending.events) {
      if (!handled.has(event.eventId)) {
        for (const item of event.batch.successes) {
          const old = documents.get(item.document.id);
          documents.set(item.document.id, {...item.document, dirty:old?.dirty ?? false, buffer:old?.buffer ?? ''});
        }
        records.push(event); handled.add(event.eventId);
      }
      await invoke('ack_open_event', {eventId:event.eventId, accepted:true});
    }
    } while (pending.events.length || drainRequested);
    report(); return {records, count:documents.size, failures:pending.failures};
  })().finally(() => { drainTask = undefined; });
  return drainTask;
}
window.addEventListener('keydown', event => { if (event.key === 'Escape') fullscreen(false).catch(error => { status.textContent=String(error); }); });
document.querySelector('#drain').onclick = drain;
document.querySelector('#enter').onclick = () => fullscreen(true).then(report);
document.querySelector('#exit').onclick = () => fullscreen(false).then(report);
window.native02 = {invoke, drain, fullscreen, info:() => ({records,count:documents.size,bridgeReady,bridgeHasTauri,frameFocused,rejected,escapeCount,userAgent:navigator.userAgent}), markDirty:id => {const doc=documents.get(id);doc.dirty=true;doc.buffer='unsaved prototype buffer';}, document:id=>documents.get(id), frameFocus:()=>{ frameFocused=false;frame.contentWindow.postMessage({protocol:'fast-file-native02',token,generation,action:'FOCUS'},'*'); }};
// A wakeup is only a hint. Initial drain also handles events received before ready.
window.__TAURI__.event.listen('fast-file:open-events-available', drain).then(drain);
window.__TAURI__.event.listen('fast-file:reader-fullscreen-state', event => { if(event.payload.confirmed)document.body.classList.toggle('reader-fullscreen', event.payload.actual); });
report();
