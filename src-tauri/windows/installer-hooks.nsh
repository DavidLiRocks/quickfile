; Register the per-user Open With candidate via Applications. Tauri's built-in
; fileAssociations installer macro writes the default ProgID of each extension.
!macro QF_SupportedType TYPE
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".${TYPE}" ""
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\DefaultIcon" "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0'
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
  !insertmacro QF_SupportedType pdf
  !insertmacro QF_SupportedType md
  !insertmacro QF_SupportedType markdown
  !insertmacro QF_SupportedType html
  !insertmacro QF_SupportedType htm
  !insertmacro QF_SupportedType txt
  !insertmacro QF_SupportedType text
  !insertmacro QF_SupportedType log
  !insertmacro QF_SupportedType ini
  !insertmacro QF_SupportedType conf
  !insertmacro QF_SupportedType cfg
  !insertmacro QF_SupportedType properties
  !insertmacro QF_SupportedType csv
  !insertmacro QF_SupportedType tsv
  !insertmacro QF_SupportedType yaml
  !insertmacro QF_SupportedType yml
  !insertmacro QF_SupportedType toml
  !insertmacro QF_SupportedType json
  !insertmacro QF_SupportedType xml
  !insertmacro QF_SupportedType js
  !insertmacro QF_SupportedType mjs
  !insertmacro QF_SupportedType cjs
  !insertmacro QF_SupportedType jsx
  !insertmacro QF_SupportedType ts
  !insertmacro QF_SupportedType mts
  !insertmacro QF_SupportedType cts
  !insertmacro QF_SupportedType tsx
  !insertmacro QF_SupportedType css
  !insertmacro QF_SupportedType py
  !insertmacro QF_SupportedType pyi
  !insertmacro QF_SupportedType go
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ReadRegStr $0 HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" ""
  ${If} $0 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
    DeleteRegKey HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
!macroend
