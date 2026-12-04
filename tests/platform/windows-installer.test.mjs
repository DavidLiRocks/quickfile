import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = name => readFile(new URL(name, import.meta.url), 'utf8');

test('Windows NSIS installs per user and advertises the supported extensions as Open With candidates', async () => {
  const windows = JSON.parse(await read('../../src-tauri/tauri.windows.conf.json'));
  assert.deepEqual(windows.bundle.targets, ['nsis']);
  assert.equal(windows.bundle.windows.nsis.installMode, 'currentUser');
  assert.equal(windows.mainBinaryName, 'quickfile-reader');
  assert.equal(windows.bundle.windows.webviewInstallMode.type, 'downloadBootstrapper');
  assert.equal(windows.bundle.fileAssociations, undefined);

  const hooks = await read('../../src-tauri/' + windows.bundle.windows.nsis.installerHooks);
  const types = JSON.parse(await read('../../src/domain/file-types.json'));
  const advertised = [...hooks.matchAll(/!insertmacro \$\{MACRO\} (\w+)/g)].map(match => match[1]);
  assert.deepEqual(advertised.sort(), types.flatMap(type => type.extensions).sort());
  assert.doesNotMatch(hooks, /UserChoice|HKLM|APP_ASSOCIATE/i);
  assert.match(hooks, /NSIS_HOOK_POSTUNINSTALL[\s\S]*QF_ReadOwner[\s\S]*DeleteRegKey \/ifempty HKCU/);
});

test('the installer checks for active usage before mutation and upgrades in place', async () => {
  const installer = await read('../../src-tauri/windows/installer.nsi');
  const guard = await read('../../src-tauri/windows/install-guard.nsh');
  assert.doesNotMatch(installer, /CheckIfAppIsRunning|ExecWait[^\n]*\$R1[^\n]*\$0|PageLeaveReinstall/);
  assert.match(installer, /Function \.onInit\s+!insertmacro QF_AcquireInstallerGuard/);
  assert.match(installer, /Function un\.onInit\s+!insertmacro QF_AcquireInstallerGuard/);
  assert.match(installer, /Section Install\s+!insertmacro QF_CheckInstallExecutables\s+SetOutPath/);
  assert.match(installer, /Section Uninstall\s+!insertmacro QF_CheckInstallExecutables/);
  assert.match(guard, /RmRegisterResources[\s\S]*RmGetList/);
  assert.match(guard, /QuietUninstallString[\s\S]*-Wait -PassThru[\s\S]*exit \$\$result/);
  assert.doesNotMatch(guard, /RmShutdown|TerminateProcess|KillProcess/);
});
