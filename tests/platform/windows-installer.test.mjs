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
  assert.match(hooks, /QF_RemoveOwnCandidate[\s\S]*QF_ReadOwner[\s\S]*DeleteRegKey \/ifempty HKCU/);
  assert.match(hooks, /NSIS_HOOK_POSTUNINSTALL[\s\S]*QF_RemoveOwnCandidate "\$\{QF_LEGACY_CANDIDATE\}"/);
  assert.match(hooks, /\$QfExistingBinary == "quickfile\.exe"[\s\S]*ReadRegStr[\s\S]*\$1 S== '[^'\r\n]*\$QfExistingDir\\quickfile\.exe[^'\r\n]*%1[^'\r\n]*'[\s\S]*QF_RegistryKey "\$\{QF_LEGACY_CANDIDATE\}\\shell\\open\\command"/);
});

test('the installer checks for active usage before mutation and upgrades in place', async () => {
  const installer = await read('../../src-tauri/windows/installer.nsi');
  const guard = await read('../../src-tauri/windows/install-guard.nsh');
  assert.doesNotMatch(installer, /CheckIfAppIsRunning|ExecWait[^\n]*\$R1[^\n]*\$0|PageLeaveReinstall/);
  assert.match(installer, /Function \.onInit\s+!insertmacro QF_AcquireInstallerGuard/);
  assert.match(installer, /Function un\.onInit\s+!insertmacro QF_AcquireInstallerGuard/);
  assert.match(installer, /Section Install\s+\$\{If\} \$QfExistingDir != ""\s+StrCpy \$INSTDIR \$QfExistingDir\s+\$\{EndIf\}\s+!insertmacro QF_CheckInstallExecutables\s+Call QF_CreatePayloadDirectory/);
  assert.match(installer, /Section Uninstall\s+!insertmacro QF_VerifyUninstallRegistration\s+!insertmacro QF_CheckInstallExecutables/);
  assert.match(installer, /Remove registry information for add\/remove programs\s+!insertmacro QF_VerifyUninstallRegistration/);
  assert.match(installer, /Function InstallDirectoryPre[\s\S]*\$\{OrIf\} \$QfExistingDir != ""\s+Abort/);
  assert.match(guard, /RmRegisterResources[\s\S]*RmGetList/);
  assert.match(guard, /QuietUninstallString[\s\S]*-Wait -PassThru[\s\S]*exit \$\$result/);
  assert.match(guard, /QF_VerifyUninstallRegistration[\s\S]*\$QfExistingDir S!= \$INSTDIR/);
  assert.doesNotMatch(guard, /RmShutdown|TerminateProcess|KillProcess/);
});

test('setup checks both staged executables and commits registration before removing the legacy program', async () => {
  const installer = await read('../../src-tauri/windows/installer.nsi');
  const payload = await read('../../src-tauri/windows/install-payload.nsh');
  const install = installer.slice(installer.indexOf('Section Install\n'), installer.indexOf('Function .onInstSuccess'));
  assert.match(install, /File \/oname=application\.new\.exe[^\n]+\n\s+!insertmacro QF_CheckStagedExecutable/);
  assert.match(install, /WriteUninstaller "\$QfPayloadDir\\uninstall\.new\.exe"\s+!insertmacro QF_CheckStagedExecutable/);
  assert.match(install, /QF_StageOpenWith[\s\S]*QF_PublishExecutable "application\.new\.exe"[\s\S]*QF_PublishExecutable "uninstall\.new\.exe"[\s\S]*Call QF_CommitRegistration[\s\S]*Delete "\$INSTDIR\\\$OldMainBinaryName"/);
  assert.match(payload, /Function QF_AbortInstall[\s\S]*RollbackTransaction[\s\S]*QF_RestoreExecutable "uninstall\.exe"[\s\S]*QF_RestoreExecutable "\$\{MAINBINARYNAME\}\.exe"[\s\S]*SetErrorLevel 1603/);
});

test('the finish page records launch intent and keeps shortcut writes under the installer lock', async () => {
  const installer = await read('../../src-tauri/windows/installer.nsi');
  const hooks = await read('../../src-tauri/windows/installer-hooks.nsh');
  assert.match(installer, /MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateOrUpdateDesktopShortcut/);
  assert.match(installer, /Function RunMainBinary\s+;[^\r\n]*\s+StrCpy \$RunFromFinishPage 1\s+FunctionEnd/);
  assert.match(installer, /Function \.onInstSuccess\s+;[^\r\n]*\s+!insertmacro QF_ReleaseInstallerGuard[\s\S]*RunAsUser[\s\S]*\$\{ElseIf\} \$RunFromFinishPage = 1\s+nsis_tauri_utils::RunAsUser/);
  assert.doesNotMatch(hooks, /ReleaseMutex|QF_ReleaseInstallerGuard/);
});
