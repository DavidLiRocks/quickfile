import { instance } from '@viz-js/viz';
import { parseDot } from './dot-model';
const vizReady=instance();
self.onmessage = async (event: MessageEvent<{ source: string; theme?: 'light' | 'dark' }>) => {
  try {
    const start = performance.now(); const model = parseDot(event.data.source); const parsed = performance.now();
    if (event.data.theme !== undefined && !['light', 'dark'].includes(event.data.theme)) throw new Error('IPC_PAYLOAD_INVALID');
    const dark = event.data.theme === 'dark', foreground = dark ? '#d8dee7' : '#24292f';
    const viz = await vizReady; const svg = viz.renderString(event.data.source, { format: 'svg', engine: 'dot',
      graphAttributes: { bgcolor: dark ? '#171b21' : '#ffffff', fontcolor: foreground, color: foreground },
      nodeAttributes: { color: foreground, fontcolor: foreground }, edgeAttributes: { color: foreground, fontcolor: foreground } });
    self.postMessage({ model, svg, parseMs: parsed-start, layoutMs: performance.now()-parsed });
  } catch(error) { self.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
};
void vizReady.then(()=>self.postMessage({type:'READY'}),error=>self.postMessage({error:String(error)}));
