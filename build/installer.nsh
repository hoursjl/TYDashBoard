; DesktopBoard custom NSIS hooks.
; User data is stored outside the installation directory so upgrades keep it.

!macro customUnInit
  ; Preserve data by default. Treat closing the prompt as "No".
  StrCpy $R9 "1"
  MessageBox MB_YESNO|MB_ICONQUESTION "是否保留桌面看板的用户数据？$\r$\n$\r$\n选择“是”：卸载程序但保留工作区、任务记录和提醒。$\r$\n选择“否”：同时删除全部用户数据。" IDYES +2
  StrCpy $R9 "0"
!macroend

!macro customUnInstall
  ; electron-builder does not delete app data by default. Delete it only when
  ; the user explicitly chose No in the prompt above.
  ${If} $R9 == "0"
    DetailPrint "Deleting DesktopBoard user data"
    SetShellVarContext current
    RMDir /r "$APPDATA\desktop-board"
  ${Else}
    DetailPrint "Keeping DesktopBoard user data"
  ${EndIf}
!macroend
