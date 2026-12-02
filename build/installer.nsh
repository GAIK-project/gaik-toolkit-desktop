; Additions to electron-builder's NSIS installer (picked up as build/installer.nsh).

; Every install keeps a copy of the installer in %LOCALAPPDATA% for
; electron-updater. GAIK Desktop has no auto-update, so the copy is only disk.
!define GAIK_UPDATER_CACHE "$LOCALAPPDATA\gaik-toolkit-desktop-updater"

; The engine: Python, its packages and uv's cache, downloaded again on the next
; first start. Settings and history stay. "cache" is where 0.1.1 kept uv's
; cache, the same folder as Chromium's own "Cache".
!macro gaikRemoveEngine BASE
  RMDir /r "${BASE}\engine"
  RMDir /r "${BASE}\python"
  RMDir /r "${BASE}\uv-cache"
  RMDir /r "${BASE}\cache"
!macroend

!macro customInstall
  ; electron always uses per user app data
  ${if} $installMode == "all"
    SetShellVarContext current
  ${endif}
  Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  RMDir "${GAIK_UPDATER_CACHE}"
  ${if} $installMode == "all"
    SetShellVarContext all
  ${endif}
!macroend

!macro customUnInstall
  ; An upgrade runs the old uninstaller too: keep the engine for the new version.
  ${ifNot} ${isUpdated}
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    RMDir /r "${GAIK_UPDATER_CACHE}"
    ; Electron names the data folder after package.json "name".
    !insertmacro gaikRemoveEngine "$APPDATA\${APP_PACKAGE_NAME}"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endif}
!macroend
