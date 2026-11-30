import { renderDot, renderDotWithWorker } from '../renderers/diagrams/frame-engine';
import { parseDot } from '../renderers/diagrams/dot-model';
import type { DiagramOutput } from '../renderers/diagrams/contracts';
import { AC46_STALL_SOURCE, AC46_SVG_BYTES_SOURCE, AC46_SVG_NODES_SOURCE } from './diagram-limit-inputs';

interface FaultRecord {
  id: number;
  kind: 'controlled-worker-stall' | 'controlled-svg-bytes' | 'controlled-svg-nodes' | 'actual-dot-recovery';
  evidence: 'controlled-fault-injection' | 'actual-dot-layout';
  sourceBytes: number; itemCount: number; edgeCount: number;
  createdAt: number; readyAt?: number; postAt?: number; computeStartedAt?: number; terminatedAt?: number; completedAt?: number;
  terminateCalls: number; outcome?: string; rawSvgBytes?: number; suppliedSvgNodes?: number;
}

/** Only imported through acceptance-observer's compile-time gated module tree.
 * No mutable global API: fixed exact source markers are the sole fault selectors.
 */
export function createAcceptanceDiagramFaults() {
  if (!__FAST_FILE_ACCEPTANCE__) throw new Error('AC46_ACCEPTANCE_BUILD_REQUIRED');
  const records: FaultRecord[] = [];
  let nextId = 0, activeInjectedWorkers = 0, stallConsumed = false;
  const record = (source: string, kind: FaultRecord['kind'], injected = true): FaultRecord => {
    const model = parseDot(source); // Actual input/model contract still precedes every injected layout.
    const value: FaultRecord = { id: ++nextId, kind, evidence: injected ? 'controlled-fault-injection' : 'actual-dot-layout',
      sourceBytes: new TextEncoder().encode(source).length, itemCount: model.itemCount, edgeCount: model.edgeCount,
      createdAt: performance.now(), terminateCalls: 0 };
    records.push(value); if (records.length > 16) records.shift(); return value;
  };
  const render = async (source: string, signal: AbortSignal): Promise<DiagramOutput> => {
    signal.throwIfAborted();
    const marker = source.trimEnd();
    if (marker === AC46_SVG_BYTES_SOURCE || marker === AC46_SVG_NODES_SOURCE) {
      const bytes = marker === AC46_SVG_BYTES_SOURCE;
      const row = record(source, bytes ? 'controlled-svg-bytes' : 'controlled-svg-nodes');
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80">'
        + (bytes ? '<path d="M0 0L2 2"/>' + ' '.repeat(2 * 1024 * 1024) : '<path d="M0 0L2 2"/>'.repeat(10001)) + '</svg>';
      row.rawSvgBytes = new TextEncoder().encode(svg).length; row.suppliedSvgNodes = bytes ? 2 : 10002;
      row.completedAt = performance.now(); row.outcome = 'controlled-output-supplied-for-production-policy';
      return { svg, model: parseDot(source), svgNodes: row.suppliedSvgNodes, parseMs: 0, layoutMs: 0 };
    }
    if (marker !== AC46_STALL_SOURCE) return renderDot(source, signal);
    if (stallConsumed) {
      const row = record(source, 'actual-dot-recovery', false);
      try { const result = await renderDot(source, signal); row.outcome = 'actual-dot-success'; return result; }
      catch (error) { row.outcome = String(error); throw error; }
      finally { row.completedAt = performance.now(); }
    }
    stallConsumed = true;
    const row = record(source, 'controlled-worker-stall');
    const worker = new Worker(new URL('./acceptance-dot-stall.worker.ts', import.meta.url), { type: 'module' });
    const receipt = new MessageChannel();
    activeInjectedWorkers++;
    const ready = (event: MessageEvent) => { if (event.data?.type === 'READY') row.readyAt = performance.now(); };
    worker.addEventListener('message', ready);
    receipt.port1.onmessage = event => {
      if (event.data?.type === 'COMPUTE_STARTED' && event.data.itemCount === row.itemCount && event.data.edgeCount === row.edgeCount) row.computeStartedAt = performance.now();
    };
    const post = worker.postMessage.bind(worker), terminate = worker.terminate.bind(worker);
    worker.postMessage = message => {
      row.postAt = performance.now(); post({ ...message, receipt: receipt.port2 }, [receipt.port2]);
    };
    worker.terminate = () => {
      terminate(); // Real platform Worker.terminate; record only after the call returned.
      row.terminateCalls++;
      if (row.terminatedAt === undefined) { row.terminatedAt = performance.now(); activeInjectedWorkers--; }
      receipt.port1.close(); receipt.port2.close();
    };
    try { const result = await renderDotWithWorker(worker, source, signal, 3000); row.outcome = 'unexpected-success'; return result; }
    catch (error) { row.outcome = String(error); throw error; }
    finally { row.completedAt = performance.now(); worker.removeEventListener('message', ready); }
  };
  return {
    renderDot: render,
    snapshot: () => ({ enabled: true, scope: 'acceptance-only controlled faults; ordinary DOT uses production renderDot',
      activeInjectedWorkers, stallConsumed, records: records.map(row => ({ ...row })) }),
    clear() { if (!activeInjectedWorkers) { records.length = 0; stallConsumed = false; } },
  };
}
