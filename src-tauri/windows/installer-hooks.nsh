!include "${__FILEDIR__}\install-guard.nsh"
!include "${__FILEDIR__}\install-payload.nsh"
!define QF_LEGACY_CANDIDATE "Software\Classes\Applications\quickfile.exe"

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
  !insertmacro QF_RegistryString ".${TYPE}" ""
!macroend

!macro QF_DeleteType TYPE
  DeleteRegValue HKCU "$2\SupportedTypes" ".${TYPE}"
!macroend

!macro QF_ReadOwner KEY
  ReadRegStr $0 HKCU "${KEY}" "QuickFileInstallerOwner"
  ReadRegStr $1 HKCU "${KEY}\shell\open\command" ""
!macroend

!macro QF_StageOpenWith
  StrCpy $2 "Software\Classes\Applications\${MAINBINARYNAME}.exe"
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w r2, i 0, i 0x20119, *p.r3)i.r4'
  ${If} $4 = 0
    System::Call 'advapi32::RegCloseKey(p r3)i'
    !insertmacro QF_ReadOwner "$2"
    ${If} $0 == "${BUNDLEID}"
    ${AndIf} $1 S== '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
      StrCpy $4 2
    ${EndIf}
  ${ElseIf} $4 <> 2
    Call QF_AbortInstall
  ${EndIf}
  ${If} $4 = 2
    !insertmacro QF_RegistryKey "$2"
    !insertmacro QF_RegistryString "QuickFileInstallerOwner" "${BUNDLEID}"
    !insertmacro QF_RegistryString "FriendlyAppName" "${PRODUCTNAME}"
    !insertmacro QF_RegistryKey "$2\DefaultIcon"
    !insertmacro QF_RegistryString "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0'
    !insertmacro QF_RegistryKey "$2\shell\open\command"
    !insertmacro QF_RegistryString "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
    !insertmacro QF_RegistryKey "$2\SupportedTypes"
    !insertmacro QF_OpenWithTypes QF_WriteType
  ${EndIf}
  ; Keep the old Applications ProgID working for Windows choices that already
  ; refer to it. An independent portable command never grants ownership.
  ${If} $QfExistingBinary == "quickfile.exe"
    ReadRegStr $1 HKCU "${QF_LEGACY_CANDIDATE}\shell\open\command" ""
    ${If} $1 S== '$\"$QfExistingDir\quickfile.exe$\" $\"%1$\"'
      ReadRegStr $1 HKCU "${QF_LEGACY_CANDIDATE}\DefaultIcon" ""
      !insertmacro QF_RegistryKey "${QF_LEGACY_CANDIDATE}"
      !insertmacro QF_RegistryString "QuickFileInstallerOwner" "${BUNDLEID}"
      !insertmacro QF_RegistryKey "${QF_LEGACY_CANDIDATE}\shell\open\command"
      !insertmacro QF_RegistryString "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
      ${If} $1 S== '$\"$QfExistingDir\quickfile.exe$\",0'
        !insertmacro QF_RegistryKey "${QF_LEGACY_CANDIDATE}\DefaultIcon"
        !insertmacro QF_RegistryString "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0'
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro QF_RemoveOwnCandidate KEY
  StrCpy $2 "${KEY}"
  !insertmacro QF_ReadOwner "$2"
  ${If} $0 == "${BUNDLEID}"
  ${AndIf} $1 S== '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
    !insertmacro QF_OpenWithTypes QF_DeleteType
    DeleteRegValue HKCU "$2" "QuickFileInstallerOwner"
    ReadRegStr $1 HKCU "$2" "FriendlyAppName"
    ${If} $1 == "${PRODUCTNAME}"
      DeleteRegValue HKCU "$2" "FriendlyAppName"
    ${EndIf}
    ReadRegStr $1 HKCU "$2\DefaultIcon" ""
    ${If} $1 S== '$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0'
      DeleteRegValue HKCU "$2\DefaultIcon" ""
    ${EndIf}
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

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro QF_RemoveOwnCandidate "Software\Classes\Applications\${MAINBINARYNAME}.exe"
  !insertmacro QF_RemoveOwnCandidate "${QF_LEGACY_CANDIDATE}"
!macroend
