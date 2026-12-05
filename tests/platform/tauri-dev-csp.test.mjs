import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

test('Vite serves the app document with the production child-frame boundary', async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const base = JSON.parse(await readFile(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
  const cacheDir = await mkdtemp(path.join(tmpdir(), 'quickfile-vite-policy-'));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  const server = await createServer({ root, cacheDir, server: { host: '127.0.0.1', port: 0, watch: null } });
  try {
    await server.listen();
    const address = server.httpServer.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<div id="app">/);
    const framePolicy = base.app.security.csp.match(/(?:^|;)\s*(frame-src [^;]+)/)[1];
    const delivered = response.headers.get('content-security-policy');
    assert.ok(delivered?.split(';').map(value => value.trim()).includes(framePolicy));
  } finally {
    await server.close();
  }
});
