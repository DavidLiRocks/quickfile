import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from 'vite';

test('fixture servers cannot replace the running app’s HTML worker dependencies', async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const app = await resolveConfig({ root }, 'serve');
  assert.ok(app.optimizeDeps.include.includes('parse5'));
  for (const name of ['integration-shell', 'product-editing']) {
    const configFile = path.join(root, 'tests', name, 'vite.config.ts');
    const fixture = await resolveConfig({ root, configFile }, 'serve');
    assert.notEqual(app.cacheDir, fixture.cacheDir, `${name} shares the app's optimized dependencies`);
  }
});
