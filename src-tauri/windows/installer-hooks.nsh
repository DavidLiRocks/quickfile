!include "${__FILEDIR__}\install-guard.nsh"

; The unique executable keeps an existing Applications\quickfile.exe candidate
; independent. Neither candidate changes an extension's default ProgID.
!macro QF_OpenWithTypes MACRO
  !insertmacro ${MACRO} pdf
  !insertmacro ${MACRO} md
  !insertmacro ${MACRO} markdown
  !insertmacro ${MACRO} html
  !insertmacro ${MACRO} htm
  !insertmacro ${MACRO} txt
  !insertmacro ${MACRO} text
  !insertmacro ${MACRO} log
  !insertmacro ${MACRO} ini
  !insertmacro ${MACRO} conf
  !insertmacro ${MACRO} cfg
  !insertmacro ${MACRO} properties
  !insertmacro ${MACRO} csv
  !insertmacro ${MACRO} tsv
  !insertmacro ${MACRO} yaml
  !insertmacro ${MACRO} yml
  !insertmacro ${MACRO} toml
  !insertmacro ${MACRO} json
  !insertmacro ${MACRO} xml
  !insertmacro ${MACRO} js
  !insertmacro ${MACRO} mjs
  !insertmacro ${MACRO} cjs
  !insertmacro ${MACRO} jsx
  !insertmacro ${MACRO} ts
  !insertmacro ${MACRO} mts
  !insertmacro ${MACRO} cts
  !insertmacro ${MACRO} tsx
  !insertmacro ${MACRO} css
  !insertmacro ${MACRO} py
  !insertmacro ${MACRO} pyi
  !insertmacro ${MACRO} go
!macroend

!macro QF_WriteType TYPE
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".${TYPE}" ""
!macroend

!macro QF_DeleteType TYPE
  DeleteRegValue HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".${TYPE}"
!macroend

!macro QF_ReadOwner KEY
  ReadRegStr $0 HKCU "${KEY}" "QuickFileInstallerOwner"
  ReadRegStr $1 HKCU "${KEY}\shell\open\command" ""
!macroend

!macro NSIS_HOOK_POSTINSTALL
  StrCpy $2 "Software\Classes\Applications\${MAINBINARYNAME}.exe"
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w r2, i 0, i 0x20119, *p.r3)i.r4'
  ${If} $4 = 0
    System::Call 'advapi32::RegCloseKey(p r3)i'
    !insertmacro QF_ReadOwner "$2"
    ${If} $0 == "${BUNDLEID}"
    ${AndIf} $1 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
      StrCpy $4 2
    ${EndIf}
  ${EndIf}
  ${If} $4 = 2
    WriteRegStr HKCU "$2" "QuickFileInstallerOwner" "${BUNDLEID}"
    WriteRegStr HKCU "$2" "FriendlyAppName" "${PRODUCTNAME}"
    WriteRegStr HKCU "$2\DefaultIcon" "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0'
    WriteRegStr HKCU "$2\shell\open\command" "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
    !insertmacro QF_OpenWithTypes QF_WriteType
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
  ; The finish page and /R can launch the app once all writes are complete.
  System::Call 'kernel32::ReleaseMutex(p $QfInstallerGuard)i'
  System::Call 'kernel32::CloseHandle(p $QfInstallerGuard)i'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  StrCpy $2 "Software\Classes\Applications\${MAINBINARYNAME}.exe"
  !insertmacro QF_ReadOwner "$2"
  ${If} $0 == "${BUNDLEID}"
  ${AndIf} $1 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
    !insertmacro QF_OpenWithTypes QF_DeleteType
    DeleteRegValue HKCU "$2" "QuickFileInstallerOwner"
    DeleteRegValue HKCU "$2" "FriendlyAppName"
    DeleteRegValue HKCU "$2\DefaultIcon" ""
    DeleteRegValue HKCU "$2\shell\open\command" ""
    DeleteRegKey /ifempty HKCU "$2\SupportedTypes"
    DeleteRegKey /ifempty HKCU "$2\DefaultIcon"
    DeleteRegKey /ifempty HKCU "$2\shell\open\command"
    DeleteRegKey /ifempty HKCU "$2\shell\open"
    DeleteRegKey /ifempty HKCU "$2\shell"
    DeleteRegKey /ifempty HKCU "$2"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
!macroend
