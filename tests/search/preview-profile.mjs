import { chromium, webkit } from '@playwright/test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
const rows = [];
for (const [engine, type] of [['chromium',chromium],['webkit',webkit]]) {
  const browser = await type.launch();
  try {
    const page = await browser.newPage({viewport:{width:1180,height:800}});
    await page.addInitScript(() => {
      window.stageProfile = {workers:[],timings:[],commits:[]};
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(url,options) {super(url,options);this.profileId=window.stageProfile.workers.length+1;window.stageProfile.workers.push({id:this.profileId,url:String(url),terminated:false});this.addEventListener('message',event=>{if(event.data?.stamp&&typeof event.data.ok==='boolean'){const row=window.stageProfile.timings.find(r=>r.id===event.data.stamp.requestId);if(row){row.workerMs=event.data.durationMs;row.received=performance.now();row.roundTrip=row.received-row.sent;}}});}
        postMessage(message,transfer){if(message?.stamp&&message.language)window.stageProfile.timings.push({id:message.stamp.requestId,worker:this.profileId,sent:performance.now(),language:message.language});super.postMessage(message,transfer??[]);}
        terminate(){window.stageProfile.workers.find(r=>r.id===this.profileId).terminated=true;super.terminate();}
      };
    });
    await page.goto('http://127.0.0.1:1495/tests/preview/fixture.html');await page.waitForFunction(()=>window.previewFixture?.ready);
    await page.evaluate(()=>{const events=window.previewFixture.events,push=events.push.bind(events);events.push=(...items)=>{for(const e of items)if(e.type==='ready')window.stageProfile.commits.push({stamp:e.stamp,at:performance.now()});return push(...items);};});
    for (const [extension,language] of [['js','javascript'],['jsx','jsx'],['ts','typescript'],['py','python']]) {
      const text=await readFile(`tests/acceptance-02/.tmp/fixtures-html-v2-20261201/performance/ordinary-100KiB-1000lines.${extension}`,'utf8');
      await page.evaluate(({text,language})=>window.previewFixture.reset('code',text,language),{text,language});
      for(let i=0;i<5;i++)rows.push({engine,extension,...await page.evaluate(async({text,i})=>{const p=window.previewFixture,start=performance.now(),prev=window.stageProfile.commits.length;await p.update(text+'\n'.repeat(i%2+1));const commit=window.stageProfile.commits[prev],format=window.stageProfile.timings.find(r=>r.id===commit.stamp.requestId);return{total:commit.at-start,...format,postReply:commit.at-format.received,workers:window.stageProfile.workers.map(w=>({...w}))};},{text,i})});
    }
  }finally{await browser.close();}
}
const outputPath = process.env.PREVIEW_PROFILE_OUTPUT ?? `test-results/0.2-validation/rv02-preview-001/${Date.now()}/stage-profile.json`;
await mkdir(dirname(outputPath), {recursive:true});
await writeFile(outputPath,JSON.stringify(rows,null,2)+'\n');
console.log(`Profile evidence: ${outputPath}`);
console.log(JSON.stringify(rows.map(({engine,extension,total,workerMs,roundTrip,postReply,worker})=>({engine,extension,total,workerMs,roundTrip,postReply,worker})),null,2));
