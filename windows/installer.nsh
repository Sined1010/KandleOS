; Included by electron-builder (electron-builder.yml: nsis.include).

; The chosen folder: uninstalling deletes all of it (RMDir /r), so a folder with other files is never taken as it is.
; electron-builder adds its own subfolder only when the path does not hold the app's name ("D:\KandleOS backups" does).
; Runs in place of electron-builder's instFilesPre, right before the files are written; a silent setup shows no pages and skips it.
!macro customPageAfterChangeDir
  !undef MUI_PAGE_CUSTOMFUNCTION_PRE
  !define MUI_PAGE_CUSTOMFUNCTION_PRE ownFolderPre

  Function ownFolderPre
    Call instFilesPre
    Call ownFolder
    Pop $0
    ${If} $0 == "no"
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      Call ownFolder
      Pop $0
      ${If} $0 == "no"
        MessageBox MB_OK|MB_ICONSTOP "$INSTDIR$\r$\n$\r$\nIn diesem Ordner liegen andere Dateien. Bitte einen leeren Ordner nehmen.$\r$\nThis folder holds other files. Please choose an empty one."
        Quit
      ${EndIf}
    ${EndIf}
  FunctionEnd

  ; Pushes "no" for a folder that holds something, but no KandleOS.
  Function ownFolder
    ${DirState} "$INSTDIR" $1
    ${If} $1 == 1
    ${AndIfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${AndIfNot} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
      Push "no"
    ${Else}
      Push "yes"
    ${EndIf}
  FunctionEnd
!macroend

; Uninstall: remove the phone-pairing firewall rule that KandleOS created for this copy (src/main/firewall.ts).
!macro customUnInstall
  ; Setup runs the old uninstaller with --updated when it installs a new version: the rule stays then.
  ${ifNot} ${isUpdated}
    ; Reading rules needs no admin rights, deleting does: Windows only asks (UAC) when this copy has a rule.
    ; Matched by program path, so a rule of another KandleOS (e.g. one run from source) is left alone.
    ; shortcut: an apostrophe in the install path breaks the quoted path and the rule stays, quote it if a user reports it.
    nsExec::Exec `powershell.exe -NoProfile -NonInteractive -Command "if (Get-NetFirewallApplicationFilter -Program '$INSTDIR\${APP_EXECUTABLE_FILENAME}' -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object DisplayName -eq 'KandleOS-Handy-Kopplung') { exit 0 } exit 1"`
    Pop $0
    ${if} $0 == 0
      ; Declining the prompt leaves the rule (it only admits this program, which is gone) and uninstalling goes on.
      ExecShellWait "runas" "netsh.exe" `advfirewall firewall delete rule name=KandleOS-Handy-Kopplung program="$INSTDIR\${APP_EXECUTABLE_FILENAME}"` SW_HIDE
    ${endIf}
  ${endIf}
!macroend
