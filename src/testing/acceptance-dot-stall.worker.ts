/// <reference lib="webworker" />
import { parseDot } from '../renderers/diagrams/dot-model';
import { AC46_STALL_SOURCE } from './diagram-limit-inputs';

// Static local worker, never evals document text. Used only in the flagged build.
self.onmessage = (event: MessageEvent<{ source: string; receipt: MessagePort }>) => {
  if (event.data.source.trimEnd() !== AC46_STALL_SOURCE) { self.postMessage({ error: 'AC46_MARKER_MISMATCH' }); return; }
  try {
    const model = parseDot(event.data.source);
    event.data.receipt.postMessage({ type: 'COMPUTE_STARTED', itemCount: model.itemCount, edgeCount: model.edgeCount });
    event.data.receipt.close();
    // A real busy Worker is killed by renderDotWithWorker's existing 3 s timer.
    for (;;) { /* controlled fault injection; no synthetic rejection */ }
  } catch (error) { self.postMessage({ error: String(error) }); }
};
self.postMessage({ type: 'READY' });
