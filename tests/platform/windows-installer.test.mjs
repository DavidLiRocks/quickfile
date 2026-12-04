import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = name => readFile(new URL(name, import.meta.url), 'utf8');

test('Windows NSIS installs per user and advertises the supported extensions as Open With candidates', async () => {
  const windows = JSON.parse(await read('../../src-tauri/tauri.windows.conf.json'));
  assert.deepEqual(windows.bundle.targets, ['nsis']);
  assert.equal(windows.bundle.windows.nsis.installMode, 'currentUser');
  assert.equal(windows.bundle.windows.webviewInstallMode.type, 'downloadBootstrapper');
  assert.equal(windows.bundle.fileAssociations, undefined);

  const hooks = await read('../../src-tauri/' + windows.bundle.windows.nsis.installerHooks);
  const types = JSON.parse(await read('../../src/domain/file-types.json'));
  const advertised = [...hooks.matchAll(/!insertmacro QF_SupportedType (\w+)/g)].map(match => match[1]);
  assert.deepEqual(advertised.sort(), types.flatMap(type => type.extensions).sort());
  assert.doesNotMatch(hooks, /UserChoice|HKLM|APP_ASSOCIATE/i);
  assert.match(hooks, /NSIS_HOOK_POSTUNINSTALL[\s\S]*ReadRegStr[\s\S]*DeleteRegKey HKCU/);
});
