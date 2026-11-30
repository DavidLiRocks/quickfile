import { DisposableScope } from '../../shared/scope';
import { acceptFrameMessage } from './protocol';
export async function probeHtml(container: HTMLElement, mode: 'blob' | 'data' = 'blob'): Promise<Record<string, unknown>> {
  const scope = new DisposableScope(); const token = crypto.randomUUID(); const nonce = crypto.randomUUID(); const generation = 1;
  try {
  const imageSource = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="green"/></svg>';
  const image = mode === 'blob' ? scope.blob(new Blob([imageSource], { type: 'image/svg+xml' })) : `data:image/svg+xml;base64,${btoa(imageSource)}`;
  const fontResponse = await fetch('/pdf/standard_fonts/LiberationSans-Regular.ttf');
  if(!fontResponse.ok) throw new Error('LOCAL_FONT_MISSING');
  const fontBytes = new Uint8Array(await fontResponse.arrayBuffer());
  if(fontBytes.length > 2*1024*1024) throw new Error('INLINE_FONT_LIMIT');
  // Opaque-origin Blob loading is blocked by Chromium partitioning and WebKit CORS.
  // Preserve sandboxing, use bounded data font/image and inline rewritten local CSS.
  const encoded: string[] = [];
  for(let i=0;i<fontBytes.length;i+=16384) encoded.push(String.fromCharCode(...fontBytes.subarray(i,i+16384)));
  const font = mode === 'blob' ? scope.blob(new Blob([fontBytes], { type: 'font/ttf' })) : `data:font/ttf;base64,${btoa(encoded.join(''))}`;
  const cssText = `@font-face{font-family:PreflightFont;src:url('${font}')}body{background:rgb(235, 242, 250);font-family:PreflightFont}#anchor-2{margin-top:2000px}`;
  const css = mode === 'blob' ? `<link rel="stylesheet" href="${scope.blob(new Blob([cssText], { type: 'text/css' }))}">` : `<style>${cssText}</style>`;
  const frame = document.createElement('iframe'); frame.title = 'Opaque HTML preflight'; frame.sandbox.add('allow-scripts');
  frame.name = JSON.stringify({ token, generation }); frame.className = 'html-probe';
  const script = new URL('/runtime/html-bridge.js', location.href).href;
  frame.srcdoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'">${css}</head><body><h1 id="anchor-1">Static HTML</h1><img alt="Local image" src="${image}"><p>Local font and CSS</p><script>document.documentElement.dataset.userScript='ran'</script><img alt="Blocked active resource" src="http://127.0.0.1:17391/image" onerror="document.documentElement.dataset.userScript='ran'"><iframe src="http://127.0.0.1:17391/frame"></iframe><form action="http://127.0.0.1:17391/form"><input></form><h2 id="anchor-2">Outline destination</h2><div style="height:800px"></div><script nonce="${nonce}" src="${script}"></script></body></html>`;
  let ready: Record<string, unknown> | undefined; let invalidAccepted = 0;
  const before = performance.now();
    const result = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('HTML_BRIDGE_TIMEOUT')), 12000); scope.own(() => clearTimeout(timer));
      const listen = (event: MessageEvent) => {
        if(!acceptFrameMessage(event, frame.contentWindow, token, generation)) return;
        if(event.data.type === 'READY') {
          ready = event.data.payload;
          // Real message dispatches with incorrect source/token/generation/schema must be ignored.
          for(const forged of [
            { source: window, data: event.data }, { source: frame.contentWindow, data: {...event.data, sessionToken:'wrong'} },
            { source: frame.contentWindow, data: {...event.data, generation:0} },
            { source: frame.contentWindow, data: {...event.data, type:'OPEN', payload:{path:'/etc/passwd'}} },
          ]) if(acceptFrameMessage(forged, frame.contentWindow, token, generation)) invalidAccepted++;
          frame.contentWindow!.postMessage({ sessionToken: token, generation, type:'NAVIGATE', payload:{anchorId:'anchor-2'} }, '*');
        } else if(event.data.type === 'POSITION' && ready) {
          resolve({ ...ready, anchorTop: event.data.payload.top, invalidAccepted, elapsedMs: performance.now()-before });
        }
      };
      addEventListener('message', listen); scope.own(() => removeEventListener('message', listen));
      container.append(frame); scope.own(() => frame.remove());
    });
    if(mode === 'blob' && (!(result.images as boolean[])[0] || !result.fontLoaded || result.background !== 'rgb(235, 242, 250)')) {
      scope.dispose();
      return { ...(await probeHtml(container,'data')), blobAttempt: result, resourceMode: 'data-inline' };
    }
    return { ...result, resourceMode: mode, inlineFontBytes:mode==='data'?fontBytes.length:0,
      inlineCssBytes:mode==='data'?new TextEncoder().encode(cssText).length:0,
      inlineImageBytes:mode==='data'?image.length:0 };
  } finally { scope.dispose(); }
}
