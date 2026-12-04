import { chromium, webkit } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, cp } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const hash = b => createHash('sha256').update(b).digest('hex');
const out = path.resolve('docs/0.3/implementation/m03-5-attachments', new Date().toISOString().replaceAll(/[:.]/g, '-') + '-idle-parse-built'); await mkdir(out);
const temporary = await mkdtemp(path.join(os.tmpdir(), 'quickfile-idle-parse-component-'));
let stdout = '', stderr = ''; const args = ['build', '--config', 'tests/m03-5/idle-parse-built.vite.config.ts', '--outDir', temporary];
const child = spawn('node_modules/.bin/vite', args, { stdio: ['ignore', 'pipe', 'pipe'] }); child.stdout.on('data', b => { stdout += b; }); child.stderr.on('data', b => { stderr += b; });
const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
await writeFile(path.join(out, 'build.json'), JSON.stringify({ args, code, stdout, stderr }, null, 2)); assert.equal(code, 0, stderr);
await cp(temporary, path.join(out, 'frontend'), { recursive: true });
const inputs=[];for(const file of ['src/renderers/markdown/parse-result-cache.ts','src/app/text-product-renderers.ts','src/renderers/contracts.ts','src/app/text-preview-host.ts','src/app/editing-runtime.ts','tests/m03-5/idle-parse-web/entry.ts','tests/m03-5/idle-parse-web/index.html','tests/m03-5/idle-parse-built.vite.config.ts','tests/m03-5/run-idle-parse-built.mjs']){const bytes=await readFile(file),target=path.join(out,'inputs',file);await mkdir(path.dirname(target),{recursive:true});await copyFile(file,target);inputs.push({path:file,bytes:bytes.length,sha256:hash(bytes)});}
const server = createServer(async (req, res) => { try { const file = path.resolve(temporary, '.' + new URL(req.url, 'http://invalid').pathname); if (!file.startsWith(temporary + path.sep)) throw Error('outside'); res.setHeader('Content-Type', ({ '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm' })[path.extname(file)] ?? 'application/octet-stream'); res.end(await readFile(file)); } catch { res.statusCode = 404; res.end(); } });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = `http://127.0.0.1:${server.address().port}`, results = [];
try { for (const [engine, driver] of [['chromium', chromium], ['webkit', webkit]]) {
  const result = { engine, startedAt: new Date().toISOString(), requests: [], pageErrors: [] }; results.push(result); const browser = await driver.launch({ headless: true });
  try { const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }); page.on('pageerror', e => result.pageErrors.push(String(e))); page.on('request', req => result.requests.push(req.url())); await page.goto(origin + '/tests/m03-5/idle-parse-web/index.html');
    await page.waitForFunction(() => !!window.idleParseResult, { timeout: 10000 }); result.component = await page.evaluate(() => Promise.race([window.idleParseResult, new Promise(resolve => setTimeout(() => resolve({ status: 'timeout' }), 25000))]));
    assert.equal(result.component.status, 'passed', JSON.stringify(result.component)); assert.deepEqual(result.pageErrors, []);
    result.status = 'passed';
  } catch (cause) { result.status = 'failed'; result.error = String(cause.stack ?? cause); process.exitCode = 1; }
  finally { await browser.close(); result.stoppedAt = new Date().toISOString(); await writeFile(path.join(out, 'result.json'), JSON.stringify({ scope: 'built actual production adapter/factory/host/realWorker + declared service doubles; browsercomponents only;notnative/RSS/official', inputs, temporary, results }, null, 2) + '\n'); }
} } finally { await new Promise(resolve => server.close(resolve)); }
console.log(JSON.stringify({ out, results: results.map(r => ({ engine: r.engine, status: r.status, checks: r.component?.results?.length, error: r.error })) }));
