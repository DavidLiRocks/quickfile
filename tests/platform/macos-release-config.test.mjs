import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { macosReleaseConfig } from '../../scripts/macos-release-config.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const readConfig = async name => JSON.parse(await readFile(path.join(root, 'src-tauri', name), 'utf8'));
const base = await readConfig('tauri.conf.json');
const macos = await readConfig('tauri.macos.conf.json');

test('macOS release guard checks the combined Tauri configuration', () => {
  const effective = macosReleaseConfig(base, macos);
  assert.equal(effective.version, base.version);
  assert.equal(effective.build.beforeBuildCommand, macos.build.beforeBuildCommand);
  assert.equal(effective.build.frontendDist, base.build.frontendDist);
  assert.deepEqual(effective.bundle.targets, ['app', 'dmg']);
  assert.deepEqual(effective.app.security.capabilities, ['main', 'macos-titlebar']);
  assert.deepEqual(effective.app.windows, [{ ...base.app.windows[0], titleBarStyle: 'Overlay',
    hiddenTitle: true, trafficLightPosition: { x: 18, y: 24 } }]);

  for (const overlay of [
    { identifier: 'dev.quickfile.native02' },
    { app: { withGlobalTauri: true } },
    { app: { 'with-global-tauri': true } },
    { app: { security: { capabilities: ['native-test'] } } },
    { app: { security: { capabilities: [{ identifier: 'driver', permissions: ['wdio-webdriver:default'] }] } } },
  ]) {
    assert.throws(() => macosReleaseConfig(base, overlay), /Production configuration required/);
  }
  const development = { ...base, app: { ...base.app, withGlobalTauri: true } };
  const cleaned = macosReleaseConfig(development, { app: { withGlobalTauri: null,
    security: { capabilities: ['main', 'desktop-only'] } } });
  assert.equal(Object.hasOwn(cleaned.app, 'withGlobalTauri'), false);
  assert.deepEqual(cleaned.app.security.capabilities, ['main', 'desktop-only']);
});
