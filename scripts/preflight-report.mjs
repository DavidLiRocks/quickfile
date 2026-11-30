import { readFile,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
const playwright=JSON.parse(await readFile('test-results/playwright.json','utf8'));
const results=[];
function visit(suites) {for(const suite of suites){for(const spec of suite.specs ?? [])for(const test of spec.tests) for(const result of test.results) results.push({title:spec.title,engine:`Playwright ${test.projectName} (not WKWebView)`,status:result.status,durationMs:result.duration,errors:result.errors,attachments:(result.attachments ?? []).filter(a=>a.body && a.contentType==='application/json').map(a=>({name:a.name,data:JSON.parse(Buffer.from(a.body,'base64').toString())}))});visit(suite.suites ?? []);}}
visit(playwright.suites);
const hash=createHash('sha256').update(await readFile('package-lock.json')).digest('hex');
await writeFile('test-results/rendering-evidence.json',JSON.stringify({version:'0.1.0 M0',lockSha256:hash,os:os.release(),arch:os.arch(),node:process.version,results},null,2)+'\n');
console.log(`${results.filter(r=>r.status==='passed').length}/${results.length} browser checks passed; evidence saved.`);
