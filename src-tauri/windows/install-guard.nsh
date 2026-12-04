; Setup owns this guard through the last file or shortcut write. The application takes
; the same per-user guard before it opens its stores or starts accepting files.
Var QfInstallerGuard
Var QfExistingDir
Var QfExistingBinary

!macro QF_AcquireInstallerGuard
  System::Call 'kernel32::GetCurrentProcess()p.r0'
  System::Call 'advapi32::OpenProcessToken(p r0, i 8, *p.r1)i.r2'
  ${If} $2 = 0
    !insertmacro QF_SetupFailed
  ${EndIf}
  System::Call 'advapi32::GetTokenInformation(p r1, i 1, p 0, i 0, *i.r2)i.r3'
  ${If} $2 = 0
    !insertmacro QF_SetupFailed
  ${EndIf}
  System::Alloc $2
  Pop $3
  System::Call 'advapi32::GetTokenInformation(p r1, i 1, p r3, i r2, *i.r2)i.r4'
  System::Call 'kernel32::CloseHandle(p r1)'
  ${If} $4 = 0
    !insertmacro QF_SetupFailed
  ${EndIf}
  System::Call '*$3(p.r4)'
  System::Call 'advapi32::ConvertSidToStringSidW(p r4, *p.r5)i.r2'
  System::Free $3
  ${If} $2 = 0
    !insertmacro QF_SetupFailed
  ${EndIf}
  System::Call 'kernel32::lstrcpyW(w .r4, p r5)p'
  System::Call 'kernel32::LocalFree(p r5)p'
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Global\${BUNDLEID}.$4.install")p.r0'
  ${If} $0 P= 0
    !insertmacro QF_SetupFailed
  ${EndIf}
  ; Keep the successful handle open until the process exits.
  System::Call 'kernel32::WaitForSingleObject(p r0, i 0)i.r1'
  ${If} $1 = 258
    !insertmacro QF_SetupBusy
  ${ElseIf} $1 <> 0
  ${AndIf} $1 <> 128
    !insertmacro QF_SetupFailed
  ${EndIf}
  StrCpy $QfInstallerGuard $0
!macroend

!macro QF_ReleaseInstallerGuard
  System::Call 'kernel32::ReleaseMutex(p $QfInstallerGuard)i'
  System::Call 'kernel32::CloseHandle(p $QfInstallerGuard)i'
!macroend

!macro QF_SetupBusy
  SetErrorLevel 1618
  MessageBox MB_OK|MB_ICONEXCLAMATION "QuickFile or its setup is running. Save your changes, exit QuickFile or wait for the other setup to finish, then try again." /SD IDOK
  Quit
!macroend

!macro QF_SetupFailed
  SetErrorLevel 1603
  MessageBox MB_OK|MB_ICONEXCLAMATION "Setup could not verify that the QuickFile installation is safe to change. Try again after closing QuickFile." /SD IDOK
  Quit
!macroend

; The current-user uninstall entry and the saved location must agree. The
; manufacturer key by itself also exists after an ordinary uninstall.
!macro QF_LoadInstalledRegistration
  StrCpy $QfExistingDir ""
  StrCpy $QfExistingBinary ""
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${UNINSTKEY}", i 0, i 0x20119, *p.r6)i.r7'
  ${If} $7 = 0
    System::Call 'advapi32::RegCloseKey(p r6)i'
    ReadRegStr $QfExistingDir SHCTX "${MANUPRODUCTKEY}" ""
    ReadRegStr $QfExistingBinary SHCTX "${UNINSTKEY}" "MainBinaryName"
    ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
    ReadRegStr $1 SHCTX "${UNINSTKEY}" "UninstallString"
    ${If} $QfExistingDir == ""
    ${OrIf} $0 S!= '$\"$QfExistingDir$\"'
    ${OrIf} $1 S!= '$\"$QfExistingDir\uninstall.exe$\"'
      !insertmacro QF_SetupFailed
    ${EndIf}
    ${If} $QfExistingBinary != "quickfile.exe"
    ${AndIf} $QfExistingBinary != "${MAINBINARYNAME}.exe"
      !insertmacro QF_SetupFailed
    ${EndIf}
  ${ElseIf} $7 <> 2
    !insertmacro QF_SetupFailed
  ${EndIf}
!macroend

!macro QF_VerifyUninstallRegistration
  !insertmacro QF_LoadInstalledRegistration
  ; Distinct names can differ only by case in a case-sensitive NTFS directory.
  ${If} $QfExistingDir S!= $INSTDIR
  ${OrIf} $QfExistingBinary S!= "${MAINBINARYNAME}.exe"
    !insertmacro QF_SetupFailed
  ${EndIf}
!macroend

; Older installations lack the guard. Restart Manager checks the exact
; executable path. This query has no facility for shutting down a process.
!macro QF_CheckExecutable PATH
  ${If} ${FileExists} "${PATH}"
    StrCpy $0 "${PATH}"
    System::Call 'rstrtmgr::RmStartSession(*i.r1, i 0, w .r2)i.r7'
    ${If} $7 <> 0
      !insertmacro QF_SetupFailed
    ${EndIf}
    System::Call 'kernel32::lstrlenW(w r0)i.r2'
    IntOp $2 $2 + 1
    IntOp $2 $2 * 2
    System::Alloc $2
    Pop $3
    System::Call 'kernel32::lstrcpyW(p r3, w r0)p'
    System::Alloc 8
    Pop $4
    System::Call '*$4(p r3)'
    System::Call 'rstrtmgr::RmRegisterResources(i r1, i 1, p r4, i 0, p 0, i 0, p 0)i.r7'
    System::Free $4
    System::Free $3
    ${If} $7 = 0
      System::Call 'rstrtmgr::RmGetList(i r1, *i.r5, *i 0, p 0, *i.r6)i.r7'
    ${EndIf}
    System::Call 'rstrtmgr::RmEndSession(i r1)i'
    ${If} $7 = 234
      !insertmacro QF_SetupBusy
    ${ElseIf} $7 <> 0
      !insertmacro QF_SetupFailed
    ${EndIf}
  ${EndIf}
!macroend

!macro QF_CheckInstallExecutables
  !insertmacro QF_CheckExecutable "$INSTDIR\${MAINBINARYNAME}.exe"
  ${If} $QfExistingDir != ""
  ${AndIf} $QfExistingBinary == "quickfile.exe"
    !insertmacro QF_CheckExecutable "$QfExistingDir\$QfExistingBinary"
  ${EndIf}
!macroend

; NSIS's ordinary uninstaller launcher starts a temporary child and returns
; before that child has an exit code. The registered quiet entry waits for the
; inner NSIS process and returns its result to the calling program.
!macro QF_RegisterQuietUninstall
  !insertmacro QF_RegistryString "QuietUninstallString" \
    `$\"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe$\" -NoProfile -NonInteractive -Command $\"\
    $$ErrorActionPreference='Stop'; \
    $$location=(Get-ItemProperty -LiteralPath 'HKCU:\${UNINSTKEY}').InstallLocation.Trim([char]34); \
    $$staging=Join-Path ([IO.Path]::GetTempPath()) ('QuickFile-'+[guid]::NewGuid()); \
    $$inner=Join-Path $$staging 'uninstall.exe'; \
    New-Item -ItemType Directory -Path $$staging | Out-Null; \
    try { \
      Copy-Item -LiteralPath (Join-Path $$location 'uninstall.exe') -Destination $$inner; \
      $$result=(Start-Process -FilePath $$inner -ArgumentList ('/S _?='+$$location) -WindowStyle Hidden -Wait -PassThru).ExitCode \
    } finally { \
      Remove-Item -LiteralPath $$inner -Force -ErrorAction SilentlyContinue; \
      Remove-Item -LiteralPath $$staging -ErrorAction SilentlyContinue \
    }; exit $$result$\"`
!macroend
