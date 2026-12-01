import { chromium, webkit } from '@playwright/test';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const base = new URL('./', import.meta.url);
const root = new URL('../../../../', base);
async function fingerprint() {
  const files = [];
  async function walk(path) { for (const d of await readdir(new URL(path, root), { withFileTypes: true })) {
    if (d.isDirectory()) await walk(path + d.name + '/'); else files.push(path + d.name);
  } }
  await walk('src/');
  files.push('tests/product-editing/fixture.ts','src-tauri/src/registry.rs','src-tauri/src/text_read.rs','src-tauri/src/open_events.rs','src-tauri/src/main.rs');
  const hashes = {};
  for (const path of files.sort()) hashes[path] = createHash('sha256').update(await readFile(new URL(path, root))).digest('hex');
  return hashes;
}
const evidence = { started: new Date().toISOString(), before: await fingerprint(), results: [] };
await writeFile(new URL('probe-before.json',base), JSON.stringify(evidence.before,null,2));
for (const [name,type] of Object.entries({chromium,webkit})) {
  const browser = await type.launch();
  try {
    const page = await browser.newPage({viewport:{width:1180,height:800}});
    const errors=[]; page.on('pageerror', e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:1486/docs/0.2/implementation/review-m02-2d-attachments/fixture.html');
    await page.waitForFunction(()=>window.productTest);
    await page.evaluate(()=>window.productTest.open(['md']));
    await page.waitForFunction(()=>!window.productTest.snapshot().pending);
    const before = await page.evaluate(()=> {
      const t=window.productTest; const editor=t.app().editing.workspace.editor;
      editor.view.dispatch({changes:{from:editor.view.state.doc.length,insert:' REVIEW DRAFT'}});
      return { buffer:t.buffer('md'), entry:t.snapshot().documents[0], queue:t.queue() };
    });
    await page.evaluate(()=>window.productTest.systemRepeats('md',2));
    await page.waitForTimeout(900);
    const after = await page.evaluate(()=> {
      const t=window.productTest; return {buffer:t.buffer('md'),entry:t.snapshot().documents[0],nativeOwner:t.nativeOwners().find(d=>d.id==='md'),queue:t.queue(),counts:t.counts(),feedback:document.body.textContent};
    });
    assert.equal(after.queue,2,'Original reproduction: neither OS event may ACK after stale owner transfer fails');
    assert.equal(after.entry.registrationId===after.nativeOwner.registrationId,false);
    assert.equal(after.buffer.text,before.buffer.text);
    // Repeated wake cannot advance past the stale head.
    await page.evaluate(()=>window.productTest.transport().desktop.onOpenAvailable(()=>{}));
    evidence.results.push({browser:name,case:'two pending system registrations of dirty open identity',before,after,errors});
    console.log(name,JSON.stringify({queue:after.queue,entryOwner:after.entry.registrationId,nativeOwner:after.nativeOwner.registrationId,dirty:after.buffer.dirty,pageErrors:errors}));
    await page.close();
  } finally { await browser.close(); }
}
evidence.after=await fingerprint(); evidence.finished=new Date().toISOString();
evidence.changed=Object.keys(evidence.before).filter(p=>evidence.before[p]!==evidence.after[p]);
await writeFile(new URL('probe-result.json',base),JSON.stringify(evidence,null,2));
console.log('changed:',JSON.stringify(evidence.changed));
