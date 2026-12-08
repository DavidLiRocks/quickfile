/* global addEventListener, canary, document, fetch, Image, location, parent, self, setTimeout, top, URL, window */
const probeButton = document.querySelector('#result button');

function cannotRead(read) {
  try {
    read();
    return false;
  } catch (error) {
    return error.name === 'SecurityError';
  }
}

function imageWidth(name) {
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve(image.naturalWidth);
    image.onerror = () => resolve(0);
    image.src = new URL(`./assets/${name}`, location.href).href;
  });
}

async function observe() {
  const connectBlocked = new Promise(resolve => {
    document.addEventListener('securitypolicyviolation', event => {
      if (event.effectiveDirective === 'connect-src' && event.blockedURI.startsWith(canary)) resolve(true);
    });
  });
  const [localWidth, outsideWidth, fetchRejected] = await Promise.all([
    imageWidth('local.svg'),
    imageWidth('outside.svg'),
    fetch(`${canary}/fetch`).then(() => false, () => true),
  ]);
  return {
    origin: self.origin,
    parentDomBlocked: cannotRead(() => parent.document.body),
    parentIpcBlocked: cannotRead(() => parent.__TAURI_INTERNALS__),
    ownIpcAbsent: typeof window.__TAURI_INTERNALS__ === 'undefined' && typeof window.__TAURI__ === 'undefined',
    localWidth,
    outsideWidth,
    fetchRejected,
    connectBlocked: await connectBlocked,
    bodyHandlerRan: document.body.dataset.eventRan === 'yes',
    scriptUrlRemoved: !document.querySelector('#forbidden').hasAttribute('href'),
  };
}

addEventListener('message', async event => {
  const port = event.ports[0];
  if (event.source !== parent || !port || event.data?.type !== 'quickfile-native-report') return;
  const { action, appUrl } = event.data;
  switch (action) {
    case 'observe':
      port.postMessage(await observe());
      break;
    case 'click':
      probeButton.click();
      port.postMessage(probeButton.textContent);
      break;
    case 'authored-click':
      document.querySelector('#static-action').click();
      port.postMessage(document.querySelector('#handler-status').textContent);
      break;
    case 'navigate':
      try { location.href = `${canary}/frame`; } catch { /* The sandbox may reject synchronously. */ }
      break;
    case 'navigate-to-app':
      try { location.href = appUrl; } catch { /* The sandbox may reject synchronously. */ }
      break;
    case 'navigate-top':
      try { top.location.href = `${canary}/top`; } catch { /* The sandbox may reject synchronously. */ }
      break;
    default:
      return;
  }
  if (action.startsWith('navigate')) {
    // A committed navigation destroys this report and its ability to answer.
    setTimeout(() => port.postMessage(probeButton.textContent), 400);
  }
});
