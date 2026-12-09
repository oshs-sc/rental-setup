!macro RefreshRentalIcon ITEM_PATH
  StrCpy $0 "${ITEM_PATH}"
  ; SHCNE_UPDATEITEM, SHCNF_PATHW
  System::Call 'shell32::SHChangeNotify(i 0x00002000, i 0x0005, w r0, p 0)'
!macroend

!macro customInstall
  Push $0
  !insertmacro RefreshRentalIcon "$appExe"
  ${If} ${FileExists} "$newDesktopLink"
    !insertmacro RefreshRentalIcon "$newDesktopLink"
  ${EndIf}
  ${If} ${FileExists} "$newStartMenuLink"
    !insertmacro RefreshRentalIcon "$newStartMenuLink"
  ${EndIf}
  Pop $0
!macroend
