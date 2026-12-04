import type { ProductRendererObserver } from '../app/product-renderers';
import type { DiagramCommittedOutput, MarkdownDiagramServiceController } from '../renderers/diagrams/service';
import { createAcceptanceDiagramFaults } from './acceptance-diagram-faults';

/** Only dynamically imported by the compile-time acceptance branch. The probe
 * exposes read-only evidence; fixed internal faults have no public control API.
 * No file, IPC, DOM mutation, active content or network capability is exposed. */
export function createAcceptanceObserver(): ProductRendererObserver {
  const faults = createAcceptanceDiagramFaults();
  const outputs = new Map<string, DiagramCommittedOutput>();
  const runs = new Map<string, {documentId:string; generation:number; controller:MarkdownDiagramServiceController}>();
  const key = (documentId:string, generation:number) => `${documentId}:${generation}`;
  const budget = 4 * 1024 * 1024;
  let retainedBytes = 0, maxActive = 0, omitted = 0;
  const clear = (runKey:string) => {
    runs.delete(runKey);
    for (const [id, output] of outputs) if (key(output.documentId,output.generation) === runKey) {
      retainedBytes -= output.svg.length * 2; outputs.delete(id);
    }
    if (!runs.size) faults.clear();
  };
  const observer:ProductRendererObserver = {
    diagramOptions: {
      renderDot: faults.renderDot,
      onOutput(output) {
        const runKey=key(output.documentId,output.generation);
        if (!runs.has(runKey)) return;
        const id=`${runKey}:${output.blockId}`, previous=outputs.get(id);
        if (previous) {retainedBytes -= previous.svg.length*2;outputs.delete(id);}
        const bytes=output.svg.length*2;
        if (bytes > budget) {omitted++;return;}
        while (retainedBytes+bytes>budget || outputs.size>=64) {
          const oldest=outputs.keys().next().value;
          if (!oldest) break;
          retainedBytes-=outputs.get(oldest)!.svg.length*2;outputs.delete(oldest);
        }
        outputs.set(id,output);retainedBytes+=bytes;
      },
      onEvent() {
        maxActive=Math.max(maxActive,...[...runs.values()].map(run=>run.controller.snapshot().active),0);
      },
    },
    diagramRun(controller,context) {
      const runKey=key(context.documentId,context.generation);
      runs.set(runKey,{documentId:context.documentId,generation:context.generation,controller});
      const dispose=()=>clear(runKey);
      context.signal.addEventListener('abort',dispose,{once:true});
      return ()=>{context.signal.removeEventListener('abort',dispose);dispose();};
    },
  };
  Object.defineProperty(window,'__QUICKFILE_ACCEPTANCE_PROBE__',{configurable:false,enumerable:false,writable:false,
    value:Object.freeze({
      output(blockId:string) {
        const active=document.querySelector<HTMLElement>('.doc-row.active')?.dataset.documentId;
        const candidates=[...outputs.values()].filter(row=>row.documentId===active&&row.blockId===blockId);
        const latest=candidates.sort((a,b)=>b.generation-a.generation)[0];
        return latest ? {...latest} : null;
      },
      snapshot(){return {retainedBytes,outputs:outputs.size,omitted,maxActive,diagramFaults:faults.snapshot(),
        runs:[...runs.values()].map(run=>({documentId:run.documentId,generation:run.generation,...run.controller.snapshot()}))};},
    })});
  return observer;
}
