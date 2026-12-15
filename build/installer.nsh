; TYDashBoard custom NSIS hooks.
; Keep the legacy user data path so renamed releases can use existing profiles.
!ifdef BUILD_UNINSTALLER
  Var DesktopBoardKeepData
!endif

!macro customUnInit
  ; Upgrades run the old uninstaller with --updated and must keep user data.
  StrCpy $DesktopBoardKeepData "1"
  ${IfNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION "是否保留 TYDashBoard 的用户数据？$\r$\n$\r$\n选择“是”：卸载程序但保留工作区、任务记录和提醒。$\r$\n选择“否”：同时删除全部用户数据。" IDYES +2
    StrCpy $DesktopBoardKeepData "0"
  ${EndIf}
!macroend

!macro customUnInstall
  ; electron-builder does not delete app data by default. Delete it only when
  ; the user explicitly chose No in the prompt above.
  ${IfNot} ${isUpdated}
  ${AndIf} $DesktopBoardKeepData == "0"
    DetailPrint "Deleting TYDashBoard user data"
    SetShellVarContext current
    RMDir /r "$APPDATA\desktop-board"
  ${Else}
    DetailPrint "Keeping TYDashBoard user data"
  ${EndIf}
!macroend
