// Runs only as the trusted nonce script in an opaque frame. No Tauri imports.
const config = JSON.parse(window.name) as { token: string; generation: number };
function post(type: string, payload: Record<string, unknown>) {
  parent.postMessage({ version: 1, sessionToken: config.token, generation: config.generation, type, payload }, '*');
}
addEventListener('message', event => {
  const data = event.data;
  if(event.source !== parent || data?.sessionToken !== config.token || data?.generation !== config.generation || data?.type !== 'NAVIGATE' || typeof data.payload?.anchorId !== 'string' || !/^anchor-[0-9]+$/.test(data.payload.anchorId)) return;
  const target = document.getElementById(data.payload.anchorId);
  if(target) { target.scrollIntoView(); post('POSITION', { anchorId: target.id, top: target.getBoundingClientRect().top }); }
});
async function ready() {
  const images = await Promise.all([...document.images].map(image => image.decode().then(() => true, () => false)));
  let fontLoaded = false;
  try { fontLoaded = (await document.fonts.load('16px PreflightFont')).length > 0; } catch { /* Reported explicitly below. */ }
  let parentBlocked = false;
  try { void parent.document.body; } catch { parentBlocked = true; }
  let networkBlocked = false;
  try { await fetch('http://127.0.0.1:17391/canary'); } catch { networkBlocked = true; }
  let popupBlocked: boolean;
  try { popupBlocked = window.open('http://127.0.0.1:17391/popup') === null; } catch { popupBlocked = true; }
  let topNavigationBlocked = false;
  try { top!.location.href = 'http://127.0.0.1:17391/navigation'; } catch { topNavigationBlocked = true; }
  const violations: string[] = [];
  const userScriptRan = document.documentElement.dataset.userScript === 'ran';
  post('READY', { images, fontLoaded, parentBlocked, networkBlocked, popupBlocked, topNavigationBlocked,
    hasTauri: '__TAURI_INTERNALS__' in window || '__TAURI__' in window, userScriptRan,
    background: getComputedStyle(document.body).backgroundColor, origin: self.origin, violations });
}
void ready();
