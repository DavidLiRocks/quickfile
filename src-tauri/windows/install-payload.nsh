Var QfPayloadDir
Var QfPublishedApp
Var QfPublishedUninstaller
Var QfInstallStep
Var QfRollbackIncomplete
Var QfRegTransaction
Var QfRegKey

Function QF_CreatePayloadDirectory
  StrCpy $QfInstallStep "staging the new application and uninstaller"
  ClearErrors
  SetOutPath "$INSTDIR"
  IfErrors 0 +2
    Call QF_AbortInstall
  ClearErrors
  GetTempFileName $0 "$INSTDIR"
  IfErrors 0 +2
    Call QF_AbortInstall
  ClearErrors
  Delete "$0"
  IfErrors 0 +2
    Call QF_AbortInstall
  System::Call 'kernel32::CreateDirectoryW(w r0, p 0)i.r1'
  ${If} $1 = 0
    Call QF_AbortInstall
  ${EndIf}
  StrCpy $QfPayloadDir $0
FunctionEnd

!macro QF_CheckStagedExecutable FILE
  IfErrors 0 +2
    Call QF_AbortInstall
  System::Call 'kernel32::GetBinaryTypeW(w "${FILE}", *i)i.R0'
  ${If} $R0 = 0
    Call QF_AbortInstall
  ${EndIf}
  ; GENERIC_WRITE, FILE_SHARE_READ, OPEN_EXISTING. Flush both outputs before publication.
  System::Call 'kernel32::CreateFileW(w "${FILE}", i 0x40000000, i 1, p 0, i 3, i 0, p 0)p.R1'
  ${If} $R1 P= -1
    Call QF_AbortInstall
  ${EndIf}
  System::Call 'kernel32::FlushFileBuffers(p R1)i.R0'
  System::Call 'kernel32::CloseHandle(p R1)i'
  ${If} $R0 = 0
    Call QF_AbortInstall
  ${EndIf}
!macroend

; A replaced file has a private backup. An unexpected pre-existing target is
; left alone. Each move is within the installation directory's own volume.
!macro QF_PublishExecutable STAGED TARGET PREVIOUS PUBLISHED
  StrCpy $QfInstallStep "replacing ${TARGET}"
  StrCpy $R2 8 ; MOVEFILE_WRITE_THROUGH
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\${TARGET}")i.R0 ?e'
  Pop $R1
  ${If} $R0 = -1
    ${If} $R1 <> 2 ; ERROR_FILE_NOT_FOUND
      Call QF_AbortInstall
    ${EndIf}
  ${Else}
    IntOp $R0 $R0 & 0x410 ; reparse point or directory
    ${If} "${PREVIOUS}" == ""
    ${OrIf} $R0 <> 0
      Call QF_AbortInstall
    ${EndIf}
    System::Call 'kernel32::CopyFileW(w "$INSTDIR\${TARGET}", w "$QfPayloadDir\${TARGET}.previous", i 1)i.R1'
    ${If} $R1 = 0
      Call QF_AbortInstall
    ${EndIf}
    StrCpy $R2 9 ; MOVEFILE_WRITE_THROUGH | MOVEFILE_REPLACE_EXISTING
  ${EndIf}
  System::Call 'kernel32::MoveFileExW(w "$QfPayloadDir\${STAGED}", w "$INSTDIR\${TARGET}", i R2)i.R0'
  ${If} $R0 = 0
    Call QF_AbortInstall
  ${EndIf}
  StrCpy ${PUBLISHED} $R2
!macroend

!macro QF_RestoreExecutable TARGET PUBLISHED
  ${If} ${PUBLISHED} = 9
    System::Call 'kernel32::MoveFileExW(w "$QfPayloadDir\${TARGET}.previous", w "$INSTDIR\${TARGET}", i 9)i.R0'
  ${ElseIf} ${PUBLISHED} = 8
    System::Call 'kernel32::DeleteFileW(w "$INSTDIR\${TARGET}")i.R0'
  ${Else}
    StrCpy $R0 1
  ${EndIf}
  ${If} $R0 = 0
    StrCpy $QfRollbackIncomplete 1
  ${EndIf}
!macroend

Function QF_RemovePayloadDirectory
  ${If} $QfPayloadDir != ""
    Delete "$QfPayloadDir\application.new.exe"
    Delete "$QfPayloadDir\uninstall.new.exe"
    Delete "$QfPayloadDir\${MAINBINARYNAME}.exe.previous"
    Delete "$QfPayloadDir\uninstall.exe.previous"
    RMDir "$QfPayloadDir"
  ${EndIf}
FunctionEnd

; Windows keeps the original uninstall and Open With values visible until this
; registry transaction commits. Rolling back never has to rewrite those values.
Function QF_BeginRegistration
  StrCpy $QfInstallStep "preparing the per-user registration"
  System::Call 'ktmw32::CreateTransaction(p 0, p 0, i 1, i 0, i 0, i 0, w "QuickFile setup")p.R0'
  ${If} $R0 P= -1
  ${OrIf} $R0 P= 0
    Call QF_AbortInstall
  ${EndIf}
  StrCpy $QfRegTransaction $R0
FunctionEnd

Function QF_CloseRegistryKey
  ${If} $QfRegKey != ""
    System::Call 'advapi32::RegCloseKey(p $QfRegKey)i'
    StrCpy $QfRegKey ""
  ${EndIf}
FunctionEnd

!macro QF_RegistryKey KEY
  Call QF_CloseRegistryKey
  StrCpy $R0 `${KEY}`
  ; HKCU, KEY_SET_VALUE
  System::Call 'advapi32::RegCreateKeyTransactedW(p 0x80000001, w R0, i 0, p 0, i 0, i 2, p 0, *p.R1, p 0, p $QfRegTransaction, p 0)i.R2'
  ${If} $R2 <> 0
    Call QF_AbortInstall
  ${EndIf}
  StrCpy $QfRegKey $R1
!macroend

!macro QF_RegistryString NAME VALUE
  StrCpy $R0 `${VALUE}`
  StrCpy $R1 `${NAME}`
  System::Call 'kernel32::lstrlenW(w R0)i.R2'
  IntOp $R2 $R2 + 1
  IntOp $R2 $R2 * 2
  System::Call 'advapi32::RegSetValueExW(p $QfRegKey, w R1, i 0, i 1, w R0, i R2)i.R3'
  ${If} $R3 <> 0
    Call QF_AbortInstall
  ${EndIf}
!macroend

!macro QF_RegistryDword NAME VALUE
  StrCpy $R0 `${VALUE}`
  StrCpy $R1 `${NAME}`
  System::Call 'advapi32::RegSetValueExW(p $QfRegKey, w R1, i 0, i 4, *i R0, i 4)i.R2'
  ${If} $R2 <> 0
    Call QF_AbortInstall
  ${EndIf}
!macroend

Function QF_CommitRegistration
  StrCpy $QfInstallStep "committing the per-user registration"
  Call QF_CloseRegistryKey
  System::Call 'ktmw32::CommitTransaction(p $QfRegTransaction)i.R0'
  ${If} $R0 = 0
    Call QF_AbortInstall
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p $QfRegTransaction)i'
  StrCpy $QfRegTransaction ""
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
FunctionEnd

Function QF_AbortInstall
  Call QF_CloseRegistryKey
  ${If} $QfRegTransaction != ""
    System::Call 'ktmw32::RollbackTransaction(p $QfRegTransaction)i'
    System::Call 'kernel32::CloseHandle(p $QfRegTransaction)i'
  ${EndIf}
  !insertmacro QF_RestoreExecutable "uninstall.exe" $QfPublishedUninstaller
  !insertmacro QF_RestoreExecutable "${MAINBINARYNAME}.exe" $QfPublishedApp
  SetOutPath "$TEMP"
  ${If} $QfRollbackIncomplete = 1
    MessageBox MB_OK|MB_ICONEXCLAMATION "QuickFile setup failed while $QfInstallStep. Recovery files are in $QfPayloadDir." /SD IDOK
  ${Else}
    Call QF_RemovePayloadDirectory
    MessageBox MB_OK|MB_ICONEXCLAMATION "QuickFile setup failed while $QfInstallStep. Check access to the installation folder and try again." /SD IDOK
  ${EndIf}
  SetErrorLevel 1603
  Quit
FunctionEnd
