import { chromium, webkit } from '@playwright/test';
import { preview } from 'vite';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const server = await preview({ configFile: 'tests/editor/vite.config.ts', preview: { host: '127.0.0.1', port: 1453, strictPort: true } });
const settle = () => new Promise(resolve => setTimeout(resolve, 1000));
function rss(rootPid) {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,comm='], { encoding: 'utf8' }).trim().split('\n').map(line => {
    const [, pid, parent, rssKiB, command] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    return { pid: Number(pid), parent: Number(parent), rssKiB: Number(rssKiB), executable: path.basename(command) };
  });
  const pids = new Set([rootPid]);
  for (let changed = true; changed;) { changed = false; for (const row of rows) if (pids.has(row.parent) && !pids.has(row.pid)) { pids.add(row.pid); changed = true; } }
  const processes = rows.filter(row => pids.has(row.pid));
  return { rssKiB: processes.reduce((sum, row) => sum + row.rssKiB, 0), processes };
}
const evidence = [];
try {
  for (const [name, browserType] of Object.entries({ chromium, webkit })) {
    const browserServer = await browserType.launchServer({ headless: true });
    const browser = await browserType.connect(browserServer.wsEndpoint());
    try {
      const rootPid = browserServer.process().pid, page = await browser.newPage();
      await page.goto('about:blank'); await settle(); const emptyBrowser = rss(rootPid);
      await page.goto('http://127.0.0.1:1453/tests/editor/fixture.html'); await page.waitForFunction(() => window.frontendReady); await settle();
      const editor = rss(rootPid), rounds = [];
      for (let round = 0; round < 3; round++) {
        const logical = await page.evaluate(async () => {
          const p = window.frontendPreflight;
          for (let i = 0; i < 20; i++) {
            const language = Object.keys(p.samples)[i % 10]; await p.reset(p.benchmarkSample(language), language, `memory-${i}`);
            const length = p.state().text.length; p.edit(length, length, ' '); await p.runFormat(false);
          }
          p.formatter.dispose(); return { dirtyBytes: p.store.dirtyBytes, historyBytes: p.store.historyBytes };
        });
        await settle(); rounds.push({ round: round + 1, ...logical, ...rss(rootPid) });
      }
      await page.evaluate(() => {
        const p = window.frontendPreflight;
        for (let i = 0; i < 20; i++) { while (p.store.undo(`memory-${i}`).accepted) { /* return to disk baseline */ } p.store.releaseClean(`memory-${i}`); }
      });
      await settle(); const released = rss(rootPid);
      evidence.push({ name, version: browser.version(), emptyBrowser, editor, rounds, released });
    } finally { await browser.close(); await browserServer.close(); }
  }
} finally { await new Promise(resolve => server.httpServer.close(resolve)); }
await mkdir('test-results', { recursive: true });
await writeFile('test-results/m02-frontend-memory.json', JSON.stringify({ measuredAt: new Date().toISOString(), scope: 'Headless Playwright browser root PID and current descendants, including observed WebKit/Chromium subprocesses. Dedicated synthetic code/editor fixture; no Tauri shell, Finder, Markdown diagrams or OS services. RSS sums may include shared pages more than once. Not AC02-51/52 or the 120/300MiB app budget.', evidence }, null, 2) + '\n');
console.log(JSON.stringify(evidence.map(({ name, version, emptyBrowser, editor, rounds, released }) => ({ name, version, emptyKiB: emptyBrowser.rssKiB, editorKiB: editor.rssKiB, roundsKiB: rounds.map(row => row.rssKiB), releasedKiB: released.rssKiB })), null, 2));
