import { instance } from '@viz-js/viz';
import { parseDot } from './dot-model';
const vizReady=instance();
self.onmessage = async (event: MessageEvent<{ source: string }>) => {
  try {
    const start = performance.now(); const model = parseDot(event.data.source); const parsed = performance.now();
    const viz = await vizReady; const svg = viz.renderString(event.data.source, { format: 'svg', engine: 'dot' });
    self.postMessage({ model, svg, parseMs: parsed-start, layoutMs: performance.now()-parsed });
  } catch(error) { self.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
};
void vizReady.then(()=>self.postMessage({type:'READY'}),error=>self.postMessage({error:String(error)}));
