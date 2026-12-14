!macro customInstall
  CreateShortCut "$SMPROGRAMS\Marco Charts.lnk" "$INSTDIR\Marco.exe" "--charts" "$INSTDIR\Marco.exe" 0
!macroend
!macro customUnInstall
  Delete "$SMPROGRAMS\Marco Charts.lnk"
!macroend
