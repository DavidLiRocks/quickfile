/* global document, parent, window */
// Trusted application bridge only. No document scripts are accepted.
const token = document.currentScript.dataset.token;
const generation = Number(document.currentScript.dataset.generation);
const send = action => parent.postMessage({protocol:'fast-file-native02',token,generation,action}, '*');
document.addEventListener('keydown', event => { if(event.key==='Escape'){event.preventDefault();send('EXIT_FULLSCREEN');} }, true);
parent.postMessage({protocol:'fast-file-native02',token,generation,action:'READY',hasTauri:typeof window.__TAURI__ !== 'undefined' || typeof window.__TAURI_INTERNALS__ !== 'undefined'}, '*');

window.addEventListener('message', event => {
  const m=event.data;
  if(event.source!==parent || !m || Object.keys(m).sort().join(',')!=='action,generation,protocol,token' || m.protocol!=='fast-file-native02' || m.token!==token || m.generation!==generation || m.action!=='FOCUS') return;
  document.querySelector('#focus').focus();send('FOCUSED');
});
