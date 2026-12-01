import { chromium, webkit } from '@playwright/test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
const routes = [['md','markdown',null],['html','html',null],['txt','text',null],['json','code','json'],['xml','code','xml'],['js','code','javascript'],['jsx','code','jsx'],['ts','code','typescript'],['tsx','code','tsx'],['css','code','css'],['py','code','python'],['go','code','go']];
const fixtureBase = process.env.PREVIEW_TIMING_FIXTURE_DIR ?? 'tests/acceptance-02/.tmp/fixtures-html-v2-20261201';
const rows = [];
for (const [engine, type] of [['chromium',chromium],['webkit',webkit]]) {
  const browser = await type.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
    await page.goto(`${process.env.PREVIEW_TIMING_BASE_URL ?? 'http://127.0.0.1:1495'}/tests/preview/fixture.html`);
    await page.waitForFunction(() => !!window.previewFixture?.ready);
    await page.evaluate(() => {
      window.previewTiming = { commits: [], longtasks: [] };
      const events = window.previewFixture.events, original = events.push.bind(events);
      events.push = (...items) => { for (const e of items) if (e.type === 'ready') window.previewTiming.commits.push({ at: performance.now(), stamp: e.stamp }); return original(...items); };
      if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
        new PerformanceObserver(list => window.previewTiming.longtasks.push(...list.getEntries().map(e => ({ start: e.startTime, duration: e.duration })))).observe({ type: 'longtask', buffered: true });
      }
    });
    for (const [extension,kind,language] of routes) {
      console.log(engine,extension);
      const bytes = await readFile(`${fixtureBase}/performance/ordinary-100KiB-1000lines.${extension}`), text = bytes.toString('utf8');
      await page.evaluate(({kind,language,text}) => window.previewFixture.reset(kind,text,language), {kind,language,text});
      const samples = [];
      for (let i=0; i<20; i++) {
        samples.push(await page.evaluate(async ({text,i}) => {
          const t = window.previewTiming, p=window.previewFixture, start=performance.now(), previous=t.commits.length;
          const sameEditor = await p.update(text + '\n'.repeat(i % 2 + 1));
          const commit = t.commits[previous], state=p.state();
          if (!commit || commit.stamp.bufferRevision !== state.revision) return { failed: 'NO_CURRENT_REVISION_COMMIT', revision: state.revision, commit, events: p.events.slice(-5) };
          const diagnostics=p.events.filter(e => e.type==='renderer' && e.event.type==='diagnostic' && e.stamp.requestId===commit.stamp.requestId);
          return {revision:state.revision, ms:commit.at-start, sameEditor, diagnostics, longtasks:t.longtasks.filter(e => e.start>=start && e.start<=commit.at)};
        }, {text,i}));
      }
      const sorted=samples.filter(s=>!s.failed).map(s=>s.ms).sort((a,b)=>a-b), p95=sorted.length===20?sorted[18]:null;
      rows.push({engine,extension,kind,language,inputBytes:bytes.length,inputSha256:createHash('sha256').update(bytes).digest('hex'),samples,p95,max:sorted.at(-1),targetMs:500,withinDiagnosticTarget:p95!==null&&p95<=500});
    }
  } finally {await browser.close();}
}
const result={recordedAt:new Date().toISOString(),fixtureBase,scope:'diagnostic only: headless Chromium/Playwright WebKit, built fixture and actual EditorHost/TextPreviewHost, warm per language, full-document transactions, 200ms debounce included; no final installed WK/P95/RSS verdict',rows};
const outputPath = process.env.PREVIEW_TIMING_OUTPUT ?? `test-results/0.2-validation/rv02-preview-001/${Date.now()}/preview-timing.json`;
await mkdir(dirname(outputPath), {recursive:true});
await writeFile(outputPath,JSON.stringify(result,null,2)+'\n');
console.log(`Timing evidence: ${outputPath}`);
console.log(JSON.stringify(rows.map(({engine,extension,p95,max,withinDiagnosticTarget})=>({engine,extension,p95,max,withinDiagnosticTarget})),null,2));
