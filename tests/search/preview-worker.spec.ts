import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
const evidence = async (name: string, value: unknown) => { const file = test.info().outputPath(name); await writeFile(file, JSON.stringify(value, null, 2) + '\n'); await test.info().attach(name, { path: file, contentType: 'application/json' }); };

test.beforeEach(async ({ page }) => { await page.goto('/tests/search/preview-worker-fixture.html'); await page.waitForFunction(() => !!window.previewWorkerFixture); });
test('completed real formatter worker survives revision disposal, queued cancellation, document and language changes, then final host disposal releases it', async ({ page }) => {
  await page.evaluate(() => window.previewWorkerFixture.reset());
  for (let revision = 1; revision <= 4; revision++) await page.evaluate(revision => window.previewWorkerFixture.update(`{"x":${revision}}`), revision);
  const warm = await page.evaluate(() => window.previewWorkerFixture.stats()); expect(warm.live).toBe(1); expect(warm.workers).toHaveLength(1); expect(warm.workers[0]).toMatchObject({ terminated: 0, replies: 5 }); expect(warm.workers[0].requests).toHaveLength(5); expect(warm.commits.map(stamp => stamp.bufferRevision)).toEqual([0, 1, 2, 3, 4]);
  const queued = await page.evaluate(() => window.previewWorkerFixture.cancelQueued()); expect(queued.workers[0].requests).toHaveLength(5); expect(queued.live).toBe(1); expect(queued.workers[0].terminated).toBe(0);
  const switched = await page.evaluate(() => window.previewWorkerFixture.reset('javascript', 'const x={a:1}'));
  expect(switched.live).toBe(1);
  // JSON and JavaScript belong to different engine families.
  expect(switched.workers).toHaveLength(2);
  expect(switched.workers[0]).toMatchObject({ terminated: 1, replies: 5 });
  expect(switched.workers[1]).toMatchObject({ terminated: 0, replies: 1 });
  expect(switched.source?.text).toBe('const x={a:1}');
  const disposed = await page.evaluate(() => window.previewWorkerFixture.dispose());
  expect(disposed.live).toBe(0);
  expect(disposed.workers.map(worker => worker.terminated)).toEqual([1, 1]);
  await evidence('real-worker-reuse.json', { warm, queued, switched, disposed });
});
test('cancelling an actual posted format task terminates the worker and only a fresh worker can commit the next document', async ({ page }) => {
  await page.evaluate(() => window.previewWorkerFixture.reset());
  const cancelled = await page.evaluate(() => window.previewWorkerFixture.cancelInFlight()); expect(cancelled.live).toBe(0); expect(cancelled.workers).toHaveLength(1); expect(cancelled.workers[0]).toMatchObject({ terminated: 1, replies: 1 }); expect(cancelled.workers[0].requests).toHaveLength(2); expect(cancelled.newCommits).toBe(0);
  const recovered = await page.evaluate(() => window.previewWorkerFixture.reset('json', '{"current":true}')); expect(recovered.workers).toHaveLength(2); expect(recovered.live).toBe(1); expect(recovered.workers[1]).toMatchObject({ replies: 1, terminated: 0 }); expect(recovered.commits.at(-1)?.documentId).toBe(recovered.workers[1].requests[0].documentId);
  const disposed = await page.evaluate(() => window.previewWorkerFixture.dispose()); expect(disposed.live).toBe(0); expect(disposed.workers.every(worker => worker.terminated === 1)).toBe(true);
  await evidence('real-worker-cancel.json', { cancelled, recovered, disposed });
});
test('three-second deadline physically terminates an unresponsive real worker while the main thread keeps yielding', async ({ page }) => {
  const result = await page.evaluate(() => window.previewWorkerFixture.timeout()); expect(result.reply).toMatchObject({ ok: false, code: 'TIMEOUT' }); expect(result.elapsed).toBeGreaterThanOrEqual(2900); expect(result.elapsed).toBeLessThan(5500); expect(result.ticks).toBeGreaterThan(25); expect(result.live).toBe(0); expect(result.workers).toHaveLength(1); expect(result.workers[0]).toMatchObject({ terminated: 1, replies: 0 });
  await evidence('real-worker-timeout.json', result);
});

test('real bundled worker formats standard JSX and Babel-only syntax offline, preserves literals/comments and reports invalid syntax', async ({ page }) => {
  const remote: string[] = []; page.on('request', request => { if (!request.url().startsWith('http://127.0.0.1:1497/') && !request.url().startsWith('blob:')) remote.push(request.url()); });
  const cases = [
    ['javascript', 'globalThis.PARSER_TEST_EXECUTED=true;export const x=1;'],
    ['javascript', 'import data from "./data.json" with {type:"json"};export const result=await Promise.resolve(data);'],
    ['javascript', 'class C{#x=1;static{this.cache=new Map()}get(){return this.#x??0}}const n=9007199254740993123456789n;const r=/a\\/b(?<group>c)+/giu;const t=tag`中文 😀 ${n}`;'],
    ['javascript', '// prettier-ignore\nconst   keep={ a:1, b : 2 };\nconst obj={a:1,/* attached */b:2}; // tail\n'],
    ['jsx', 'const C=({items,...props})=><><main {...props} title="中文">hello {items.map(x=><span key={x.id}>{x.text}</span>)}{/* keep */}</main><br/></>'],
    ['javascript', '@sealed\nclass Store { @tracked value=1; }'],
    ['javascript', '// @flow\nconst answer: number = 42;'],
    ['javascript', 'const x = do { if (ok) { 1 } else { 2 } };'],
  ] as const;
  const prettier = await import('prettier/standalone'), babel = await import('prettier/plugins/babel'), estree = await import('prettier/plugins/estree');
  const observations = [];
  for (const [language, text] of cases) {
    const expected = await prettier.format(text, { parser: 'babel', plugins: [babel, estree], filepath: language === 'jsx' ? 'source.jsx' : 'source.js', tabWidth: 2, useTabs: false, printWidth: 80, semi: true, singleQuote: false, endOfLine: 'lf', embeddedLanguageFormatting: 'off' });
    const reply = await page.evaluate(({ language, text }) => window.previewWorkerFixture.format(language, text), { language, text });
    expect(reply.ok).toBe(true); if (!reply.ok) continue; expect(reply.text).toBe(expected);
    const repeat = await page.evaluate(({ language, text }) => window.previewWorkerFixture.format(language, text), { language, text: reply.text }); expect(repeat.ok).toBe(true); if (repeat.ok) expect(repeat.text).toBe(expected);
    observations.push({ language, text, reply });
  }
  for (const text of ['const broken = {', 'const x=;', 'const x=<div><span></div>', 'const r=/[/']) expect(await page.evaluate(text => window.previewWorkerFixture.format('jsx', text), text)).toMatchObject({ ok: false, code: 'SYNTAX' });
  expect(await page.evaluate(() => (globalThis as any).pwned)).toBeUndefined(); expect(await page.evaluate(() => 'PARSER_TEST_EXECUTED' in globalThis)).toBe(false); expect(remote).toEqual([]); expect((await page.evaluate(() => window.previewWorkerFixture.stats())).live).toBe(0);
  await evidence('parser-output-compatibility.json', observations);
});
