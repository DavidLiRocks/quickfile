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
  assert.deepEqual(effective.app.security.capabilities, ['main', 'macos-titlebar', 'settings', 'update']);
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

test('only the settings webview manages associations and folders; the reader owns preference writes', async () => {
  const settings = await readConfig('capabilities/settings.json');
  const reader = await readConfig('capabilities/main.json');
  assert.deepEqual(settings.webviews, ['settings']);
  assert.ok(reader.permissions.includes('allow-publish-settings-window'));
  assert.ok(settings.permissions.includes('allow-settings-window-action'));
  assert.ok(settings.permissions.includes('allow-add-recent-generated-directory'));
  assert.ok(settings.permissions.includes('allow-set-file-association'));
  assert.deepEqual(settings.permissions.filter(p => reader.permissions.includes(p)).sort(),
    ['core:event:allow-listen', 'core:event:allow-unlisten']);
});

test('the update webview has presentation-only commands', async () => {
  const update = await readConfig('capabilities/update.json');
  assert.deepEqual(update.webviews, ['update']);
  assert.deepEqual(update.platforms, ['macOS']);
  assert.deepEqual(update.permissions.slice().sort(), [
    'allow-layout-update-window', 'allow-read-update-window', 'allow-update-window-action',
    'core:event:allow-listen', 'core:event:allow-unlisten', 'core:window:allow-start-dragging',
  ]);
});
