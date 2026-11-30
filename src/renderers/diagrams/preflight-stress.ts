import { FrameEngine } from './frame-engine';
import type { DiagramInput } from './contracts';
export async function probeDomStress(container:HTMLElement):Promise<Record<string,unknown>[]> {
  const cases:DiagramInput[] = [
    {engine:'mermaid',source:`flowchart TB\n${Array.from({length:199},(_,i)=>`n${i}[Node ${i}] --> n${i+1}[Node ${i+1}]`).join('\n')}`},
    {engine:'flow',source:`${Array.from({length:200},(_,i)=>`n${i}=>operation: Step ${i}`).join('\n')}\n${Array.from({length:200},(_,i)=>`n${i}`).join('->')}`},
    {engine:'sequence',source:`participant A\nparticipant B\n${Array.from({length:400},(_,i)=>`A->B: Message ${i}`).join('\n')}`},
  ];
  const results=[];
  for(const input of cases) {
    const engine=new FrameEngine(container);
    try {
      await engine.render({engine:input.engine,source:input.engine==='mermaid'?'flowchart LR\n A-->B':input.engine==='flow'?'a=>start: A\nb=>end: B\na->b':'A->B: Warmup'});
      const gaps:number[]=[]; let last=performance.now();
      const interval=setInterval(()=>{const now=performance.now();gaps.push(now-last);last=now;},10);
      const started=performance.now();
      try {
        const result=await engine.render(input);
        await new Promise(resolve=>setTimeout(resolve,30));
        results.push({engine:input.engine,model:result.model,parseMs:result.parseMs,layoutMs:result.layoutMs,elapsedMs:performance.now()-started,maxInputProbeGapMs:Math.max(0,...gaps),gaps,svgNodes:result.svgNodes,svgBytes:new TextEncoder().encode(result.svg).length,hardInterruptible:false});
      } finally {clearInterval(interval);}
    } finally { engine.dispose(); }
  }
  return results;
}
