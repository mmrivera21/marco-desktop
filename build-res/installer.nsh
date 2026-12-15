; Default install folder: M:\Marco when the PC has an M: drive this user can write to; otherwise electron-builder's normal
; per-user folder (%LOCALAPPDATA%\Programs\marco-desktop). An existing install keeps its recorded folder, so updates never move it.
; No M: drive -> CreateDirectory fails -> default folder. Works because the installer reads InstallLocation from this registry key right after preInit (multiUser.nsh).
!macro preInit
  SetRegView 64
  ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCmp $0 "" 0 marco_dir_done
  ClearErrors
  CreateDirectory "M:\Marco"
  IfErrors marco_dir_done
  FileOpen $1 "M:\Marco\.marco-write-test" w
  IfErrors marco_dir_done
  FileClose $1
  Delete "M:\Marco\.marco-write-test"
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "M:\Marco"
  marco_dir_done:
  SetRegView 32
!macroend
!macro customInstall
  CreateShortCut "$SMPROGRAMS\Marco Charts.lnk" "$INSTDIR\Marco.exe" "--charts" "$INSTDIR\Marco.exe" 0
  CreateShortCut "$SMPROGRAMS\Marco Stream.lnk" "$INSTDIR\Marco.exe" "--stream" "$INSTDIR\Marco.exe" 0
  CreateShortCut "$DESKTOP\Marco Stream.lnk" "$INSTDIR\Marco.exe" "--stream" "$INSTDIR\Marco.exe" 0
!macroend
!macro customUnInstall
  Delete "$SMPROGRAMS\Marco Charts.lnk"
  Delete "$SMPROGRAMS\Marco Stream.lnk"
  Delete "$DESKTOP\Marco Stream.lnk"
!macroend
