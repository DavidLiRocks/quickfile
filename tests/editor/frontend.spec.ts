import { expect, test } from '@playwright/test';
import type { FormatLanguage } from '../../src/formatters/contracts';
import { mkdir, writeFile } from 'node:fs/promises';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/editor/fixture.html'); await page.waitForFunction(() => window.frontendReady === true);
});

test('actual browser typing, independent selection/history and exact mixed bytes', async ({ page }) => {
  await page.evaluate(() => window.frontendPreflight.reset('初始', 'json'));
  const editor = page.locator('#editor .cm-content'); await editor.click(); await page.keyboard.press('End'); await page.keyboard.type('abc');
  expect(await page.evaluate(() => window.frontendPreflight.state().text)).toBe('初始abc');
  await page.keyboard.press('Meta+z'); expect(await page.evaluate(() => window.frontendPreflight.state().text)).toBe('初始');
  await page.keyboard.press('Meta+Shift+z'); expect(await page.evaluate(() => window.frontendPreflight.state().text)).toBe('初始abc');
  await page.getByRole('button', { name: '切换文档' }).click();
  const bytes = await page.evaluate(() => window.frontendPreflight.saveBytes());
  expect(Buffer.from(bytes)).toEqual(Buffer.from('\uFEFF中文\r\n第二行\n第三行\r末行😀'));
  await page.getByRole('button', { name: '切换文档' }).click(); await page.getByRole('button', { name: '切换文档' }).click();
  expect(await page.evaluate(() => window.frontendPreflight.state().text)).toBe('中文\n第二行\n第三行\n末行😀');
});

test('all offline formatter WASMs and parser plugins execute, highlight and are idempotent', async ({ page }) => {
  const remote: string[] = [];
  await page.route('**/*', async route => { const url = route.request().url(); if (!url.startsWith('http://127.0.0.1:1452/') && !url.startsWith('data:') && !url.startsWith('blob:')) { remote.push(url); await route.abort(); } else await route.continue(); });
  for (const language of ['json', 'xml', 'javascript', 'jsx', 'typescript', 'tsx', 'css', 'python', 'go', 'html'] as FormatLanguage[]) {
    const result = await page.evaluate(async language => {
      const p = window.frontendPreflight; await p.reset(p.samples[language], language);
      const before = p.state(); const first = await p.runFormat(false); const after = p.state();
      const second = first.ok ? await p.format(first.text, language) : first;
      return { first, second, before, after, executed: (globalThis as any).__user_code_ran__ };
    }, language);
    expect(result.first.ok, JSON.stringify(result.first)).toBe(true); expect(result.second.ok, JSON.stringify(result.second)).toBe(true);
    if (result.first.ok && result.second.ok) expect(result.second.text).toBe(result.first.text);
    expect(result.after).toEqual(result.before); expect(result.executed).toBeUndefined();
    await expect(page.locator('#reader .cm-content span').first()).toBeVisible();
  }
  expect(remote).toEqual([]);
  await page.screenshot({ path: `test-results/m02-frontend-${test.info().project.name}.png`, fullPage: true });
});

test('invalid Python/Go preserve current source and explicit formatting rejects stale revision', async ({ page }) => {
  for (const language of ['python', 'go'] as const) {
    const result = await page.evaluate(async language => {
      const p = window.frontendPreflight; const text = language === 'python' ? 'def broken(:\n' : 'package main\nfunc broken( {';
      await p.reset(text, language); const reply = await p.runFormat(true); return { reply, state: p.state(), text };
    }, language);
    expect(result.reply.ok).toBe(false); expect(result.state.text).toBe(result.text); expect(result.state.dirty).toBe(false);
  }
  expect(await page.evaluate(async () => {
    const p = window.frontendPreflight; await p.reset('x=1', 'python'); const revision = p.state().revision;
    const task = p.format(p.state().text, 'python'); p.edit(3, 3, '\nx=2'); const result = await task;
    return result.ok ? p.store.formatSource(p.active, revision, result.text) : result;
  })).toMatchObject({ accepted: false, reason: 'CONTENT_CHANGED' });
});

test('50,000 logical lines remain virtual and boundary transactions stay atomic', async ({ page }) => {
  await page.evaluate(() => window.frontendPreflight.reset('line\n'.repeat(49_999) + 'end', 'javascript'));
  const result = await page.evaluate(() => { const p = window.frontendPreflight; const before = p.state(); const change = p.edit(0, 0, '\n'); return { before, after: p.state(), change, rendered: document.querySelectorAll('#editor .cm-line').length }; });
  expect(result.before.lines).toBe(50_000); expect(result.after).toEqual(result.before); expect(result.change).toMatchObject({ accepted: false, reason: 'DOCUMENT_LIMIT' }); expect(result.rendered).toBeLessThan(200);
  const large = await page.evaluate(async () => {
    const p = window.frontendPreflight; await p.reset('x'.repeat(5 * 1024 * 1024 - 1), 'javascript');
    const started = performance.now(); const accepted = p.edit(0, 0, 'y'); const elapsedMs = performance.now() - started; const rejected = p.edit(0, 0, '中');
    return { accepted: { accepted: accepted.accepted }, rejected, elapsedMs, bytes: p.state().bytes, rendered: document.querySelectorAll('#editor .cm-line').length };
  });
  expect(large.accepted.accepted).toBe(true); expect(large.rejected.accepted).toBe(false); expect(large.bytes).toBe(5 * 1024 * 1024); expect(large.rendered).toBeLessThan(200);
  await test.info().attach('5MiB-edit-timing', { body: JSON.stringify(large), contentType: 'application/json' });
});

test('3s deadline terminates a real blocked worker; cancel kills Python and Go work', async ({ page }) => {
  const deadline = await page.evaluate(() => window.frontendPreflight.blockedDeadline());
  expect(deadline.reply).toMatchObject({ code: 'TIMEOUT' }); expect(deadline.terminated).toBe(1); expect(deadline.elapsed).toBeGreaterThanOrEqual(2950); expect(deadline.elapsed).toBeLessThan(4500);
  for (const language of ['python', 'go'] as const) {
    const cancelled = await page.evaluate(language => window.frontendPreflight.cancelWasm(language), language);
    expect(cancelled.warm.ok, JSON.stringify(cancelled.warm)).toBe(true); expect(cancelled.result).toMatchObject({ ok: false, code: 'CANCELLED' }); expect(cancelled.terminated).toBe(1);
  }
});

test('records cold/hot formatter samples with local assets (not full input-to-preview acceptance)', async ({ page, browserName }) => {
  const results = await page.evaluate(async () => {
    const p = window.frontendPreflight, rows = [];
    for (const language of Object.keys(p.samples) as FormatLanguage[]) {
      p.formatter.dispose(); const text = p.benchmarkSample(language), samples = [];
      for (let i = 0; i < 21; i++) { const start = performance.now(); const reply = await p.format(text, language); samples.push({ elapsedMs: performance.now() - start, ok: reply.ok, engineMs: reply.ok ? reply.durationMs : null, error: reply.ok ? null : reply }); }
      const hot = samples.slice(1).map(s => s.elapsedMs).sort((a, b) => a - b);
      rows.push({ language, bytes: new TextEncoder().encode(text).length, lines: text.split('\n').length, cold: samples[0], hotP95Ms: hot[Math.ceil(hot.length * .95) - 1], samples });
    }
    return { userAgent: navigator.userAgent, rows };
  });
  await mkdir('test-results', { recursive: true }); await writeFile(`test-results/m02-format-performance-${browserName}.json`, JSON.stringify(results, null, 2) + '\n');
  for (const row of results.rows) expect(row.samples.every(sample => sample.ok), JSON.stringify(row)).toBe(true);
});

test('records accepted CM edit to formatted DOM timing for the frontend prototype', async ({ page, browserName }) => {
  const results = await page.evaluate(async () => {
    const p = window.frontendPreflight, rows = [];
    for (const language of Object.keys(p.samples) as FormatLanguage[]) {
      await p.reset(p.benchmarkSample(language), language); await p.runFormat(false);
      const samples = [];
      for (let i = 0; i < 20; i++) {
        const started = performance.now(), length = p.host.view.state.doc.length;
        p.host.view.dispatch({ changes: { from: length, insert: ' ' }, userEvent: 'input.type' });
        await new Promise(resolve => setTimeout(resolve, 150));
        const began = performance.now(); const reply = await p.runFormat(false);
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        samples.push({ elapsedMs: performance.now() - started, beganMs: began - started, ok: reply.ok });
      }
      const sorted = samples.map(s => s.elapsedMs).sort((a, b) => a - b);
      rows.push({ language, p95Ms: sorted[Math.ceil(sorted.length * .95) - 1], samples });
    }
    return { userAgent: navigator.userAgent, scope: 'CM transaction -> 150ms pause -> formatting worker -> readonly CM DOM -> two animation frames; not native input/production app', rows };
  });
  await mkdir('test-results', { recursive: true }); await writeFile(`test-results/m02-preview-performance-${browserName}.json`, JSON.stringify(results, null, 2) + '\n');
  for (const row of results.rows) expect(row.samples.every(sample => sample.ok), JSON.stringify(row)).toBe(true);
});
