import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink, rm } from 'node:fs/promises';
import path from 'node:path';
import { homedir, tmpdir } from 'node:os';

const phase = process.env.M1_NATIVE_PHASE ?? 'create';
const evidence = path.resolve('test-results/m1-native');
const sessionFile = path.join(homedir(), 'Library/Application Support/dev.fast-file.m1-test/session-v1.json');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfLkAAAAASUVORK5CYII=', 'base64');

async function invoke(command, args = {}) {
  const result = await browser.executeAsync((command, args, done) => {
    window.__TAURI_INTERNALS__.invoke(command, args).then(done, error => done({ nativeError: JSON.stringify(error) }));
  }, command, args);
  if (result?.nativeError) throw new Error(result.nativeError);
  return result;
}
async function waitReady(name) {
  await browser.waitUntil(() => browser.execute(name => {
    const source = document.querySelector('.ff-md-source pre');
    return !!source?.textContent.includes(name) && document.querySelector('.load-status')?.hidden;
  }, name), { timeout: 20000, timeoutMsg: 'Real Markdown did not become ready: ' + name });
}
async function activate(id, heading) {
  await browser.$('[data-document-id="' + id + '"] .doc-activate').click();
  await waitReady(heading);
}
async function disk(predicate) {
  let value;
  await browser.waitUntil(async () => {
    try { value = JSON.parse(await readFile(sessionFile, 'utf8')); return predicate(value); }
    catch { return false; }
  }, { timeout: 15000, interval: 150 });
  return value;
}
async function closedDisk(predicate) {
  const until = Date.now() + 15000;
  while (Date.now() < until) {
    try { const value = JSON.parse(await readFile(sessionFile, 'utf8')); if (predicate(value)) return value; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Exit did not flush the latest session');
}

describe('M1 product shell on real macOS WKWebView (' + phase + ')', () => {
  let fixture;
  before(async () => {
    await mkdir(evidence, { recursive: true });
    await browser.waitUntil(() => browser.execute(() => [...document.querySelectorAll('.open-primary')].some(button => !button.disabled)), { timeout: 20000 });
    if (phase === 'restore') fixture = JSON.parse(await readFile(path.join(evidence, 'fixture.json'), 'utf8'));
  });

  if (phase === 'create') {
    it('opens a native batch, deduplicates symlinks and renders local/data images', async () => {
      // This is an isolated test application, never the user's production session.
      while ((await browser.$$('.doc-row')).length) {
        const count = (await browser.$$('.doc-row')).length;
        const row = await browser.$('.doc-row');
        await row.$('.doc-activate').click(); await row.$('.close-document').click();
        await browser.waitUntil(async () => (await browser.$$('.doc-row')).length < count);
      }
      const root = path.join(tmpdir(), 'fast-file-m1-' + Date.now());
      await mkdir(path.join(root, 'a'), { recursive: true }); await mkdir(path.join(root, 'b'));
      const a = path.join(root, 'a/readme.md'), b = path.join(root, 'b/readme.md'), alias = path.join(root, 'alias.md');
      const text = Array.from({ length: 180 }, (_, index) => '## Section ' + index + '\n\n中文正文 ' + index + '\n').join('\n');
      await writeFile(a, '# Native A\n\n' + text); await symlink(a, alias);
      const bText = '# Native B\n\n![local](image.png)\n\n![data](data:image/png;base64,' + png.toString('base64')
        + ')\n\n[Open next](next.md)\n\n' + text;
      await writeFile(b, bText); await writeFile(path.join(root, 'b/image.png'), png);
      await writeFile(path.join(root, 'b/next.md'), '# Native Next\n\nLocal link target.');
      const batch = await invoke('native_test_register', { paths: [a, alias, root, b] });
      assert.equal(batch.successes.length, 3); assert.equal(batch.failures.length, 1);
      assert.equal(batch.successes[0].document.id, batch.successes[1].document.id);
      fixture = { root, a, b, bText, aId: batch.successes[0].document.id, bId: batch.successes[2].document.id };
      await writeFile(path.join(evidence, 'fixture.json'), JSON.stringify(fixture));
      await waitReady('Native B');
      assert.equal((await browser.$$('.doc-row')).length, 2);
      await browser.waitUntil(() => browser.execute(() => {
        const images = [...document.querySelectorAll('.ff-md-preview img')];
        return images.length === 2 && images.every(image => image.complete && image.naturalWidth > 0 && image.src.startsWith('blob:'));
      }), { timeout: 15000, timeoutMsg: 'Native local/data images did not decode' });
      const labels = await browser.$$('.doc-path').map(node => node.getText());
      assert.ok(labels.some(label => label.includes('/a')) && labels.some(label => label.includes('/b')));
    });

    it('routes a local link and keeps pin order, positions and close fallback', async () => {
      await browser.$('.ff-md-preview a').click(); await waitReady('Native Next');
      assert.equal((await browser.$$('.doc-row')).length, 3);
      const next = await browser.$('.doc-row.active');
      await next.$('.close-document').click(); await waitReady('Native B');
      await activate(fixture.aId, 'Native A');
      await browser.$('[data-document-id="' + fixture.aId + '"] .doc-action').click();
      await browser.execute(() => { const source = document.querySelector('.ff-md-source'); source.scrollTop = 900; source.dispatchEvent(new Event('scroll')); });
      await activate(fixture.bId, 'Native B');
      await browser.$('[data-document-id="' + fixture.bId + '"] .doc-action').click();
      const pins = await browser.$$('.pinned .doc-row').map(row => row.getAttribute('data-document-id'));
      assert.deepEqual(pins, [fixture.aId, fixture.bId]);
      await activate(fixture.aId, 'Native A');
      const top = await browser.execute(() => document.querySelector('.ff-md-source').scrollTop);
      assert.ok(top > 700, 'Restored source position: ' + top);
      const saved = await disk(value => value.documents.length === 2 && value.documents.every(doc => doc.pinnedAt !== null));
      assert.equal(saved.activeDocumentId, fixture.aId);
      assert.ok(!JSON.stringify(saved).includes('fileRef'));
      await browser.saveScreenshot(path.join(evidence, 'shell.png'));
    });

    it('reloads changed content and retains readable body on native IO failure', async () => {
      await activate(fixture.bId, 'Native B');
      await writeFile(fixture.b, fixture.bText + '\n\nReloaded Native B');
      await browser.$('.toolbar-end button').click(); await waitReady('Reloaded Native B');
      await rm(fixture.b);
      await browser.$('.toolbar-end button').click();
      await browser.waitUntil(() => browser.execute(() => !document.querySelector('.document-error').hidden), { timeout: 15000 });
      assert.ok(await browser.execute(() => document.querySelector('.ff-md-source pre').textContent.includes('Reloaded Native B')));
      await writeFile(fixture.b, fixture.bText);
      await browser.$('.toolbar-end button').click(); await waitReady('Native B');
      const { pdfSample } = await import('../../tests/pdf/samples.ts');
      const pdf = path.join(fixture.root, 'sample.pdf');
      await writeFile(pdf, pdfSample({ pages: 3, outline: true }));
      const pdfBatch = await invoke('native_test_register', { paths: [pdf] });
      const pdfId = pdfBatch.successes[0].document.id;
      await browser.waitUntil(() => browser.execute(() => document.querySelectorAll('.renderer-mount canvas').length > 0
        && document.querySelector('.load-status').hidden), { timeout: 30000, timeoutMsg: 'Product PDF did not render' });
      assert.ok(await browser.execute(() => {
        const canvas = document.querySelector('.renderer-mount canvas');
        return canvas.width * canvas.height > 0;
      }));
      await browser.$('[data-document-id="' + pdfId + '"] .doc-activate').click();
      await browser.$('[data-document-id="' + pdfId + '"] .close-document').click(); await waitReady('Native B');
      await browser.$('.doc-row.active .doc-activate').click();
      await browser.$('.doc-row.active .close-document').click(); await waitReady('Native A');
      const saved = await disk(value => value.documents.length === 1 && value.documents[0].id === fixture.aId);
      assert.equal(saved.documents[0].pinnedAt !== null, true);
      const userAgent = await browser.execute(() => navigator.userAgent);
      await browser.execute(() => { document.querySelector('.ff-md-source').scrollTop = 1300; });
      await invoke('native_test_request_close');
      const flushed = await closedDisk(value => value.documents[0]?.viewState.sourceLine >= 60);
      const deadline = Date.now() + 5000;
      let exited = false;
      while (Date.now() < deadline) {
        try { await fetch('http://127.0.0.1:4446/status'); } catch { exited = true; break; }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(exited, true, 'The native close handshake must terminate the isolated application');
      // The test intentionally closed its application and verified the driver stopped.
      // There is no live WebDriver session left to delete during runner teardown.
      browser.sessionId = undefined;
      await writeFile(path.join(evidence, 'create.json'), JSON.stringify({ engine: 'native macOS WKWebView', userAgent, revision: flushed.revision,
        results: 'batch/symlink/images/link/pin/position/reload/PDF/close/exit-flush passed' }, null, 2));
    });
  } else {
    it('restores the pinned active document and reading position across application restart', async () => {
      await waitReady('Native A');
      assert.equal((await browser.$$('.doc-row')).length, 1);
      assert.equal(await browser.$('.pinned .doc-row').getAttribute('data-document-id'), fixture.aId);
      assert.ok(await browser.execute(() => document.querySelector('.ff-md-source').scrollTop > 1100));
      await browser.saveScreenshot(path.join(evidence, 'restored.png'));
      await browser.$('.doc-row.active .doc-activate').click(); await browser.$('.doc-row.active .close-document').click();
      await disk(value => value.documents.length === 0 && value.activeDocumentId === null);
      assert.equal(await browser.$('.empty-state').isDisplayed(), true);
      await writeFile(path.join(evidence, 'restore.json'), JSON.stringify({ engine: 'native macOS WKWebView', results: 'restart/pin/active/position/empty passed' }, null, 2));
    });
  }
});
