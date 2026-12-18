; Agent HUD's Windows installer hooks.
;
; The installer and uninstaller themselves are Tauri's NSIS template. These
; hooks add the clean-up the template leaves to the product: the autostart
; value the app writes under its own identifier, the product's registry keys
; that the template only removes when the app-data checkbox is ticked, and a
; question about the app's own data when that checkbox was left clear.
;
; Paths and value names come from the template's own defines, so they follow
; the product name and identifier in tauri.windows.conf.json.

!define AGENTHUD_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"

; Agent HUD's data folder is named after the app's identifier on Windows;
; builds before the identifier moved used the earlier name. Both are removed.
Function un.RemoveAgentHudData
  SetShellVarContext current
  RmDir /r "$APPDATA\app.agenthud.windows"
  RmDir /r "$LOCALAPPDATA\app.agenthud.windows"
  RmDir /r "$APPDATA\app.agenthud.next"
  RmDir /r "$LOCALAPPDATA\app.agenthud.next"
FunctionEnd

!macro NSIS_HOOK_POSTUNINSTALL
  ; Launch at login is written by the app on request, under its identifier,
  ; and by earlier builds under the product name. The template removes only
  ; the product name, so all of them are removed here.
  DeleteRegValue HKCU "${AGENTHUD_RUN_KEY}" "${PRODUCTNAME}"
  DeleteRegValue HKCU "${AGENTHUD_RUN_KEY}" "app.agenthud.windows"
  DeleteRegValue HKCU "${AGENTHUD_RUN_KEY}" "app.agenthud.next"

  ; The install location and the installer's language are the product's own
  ; registry keys. They go even when the app data is kept, so a later install
  ; is not pointed at a folder this uninstall removed.
  DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
  DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
  DeleteRegKey /ifempty HKCU "${MANUKEY}"
  DeleteRegValue SHCTX "${MANUPRODUCTKEY}" "Installer Language"
  DeleteRegKey /ifempty SHCTX "${MANUPRODUCTKEY}"
  DeleteRegKey /ifempty SHCTX "${MANUKEY}"

  ; The template's checkbox is clear by default. Keeping the app's own data is
  ; the safe choice when updating; otherwise the user is asked, and a silent
  ; uninstall removes it, so an unattended removal leaves nothing behind.
  ${If} $UpdateMode <> 1
  ${AndIf} $DeleteAppDataCheckboxState <> 1
    ${If} ${Silent}
      Call un.RemoveAgentHudData
    ${Else}
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON1 \
        "Also delete Agent HUD's settings, cache and session database?$\r$\n$\r$\n还要删除 Agent HUD 的设置、缓存与会话数据库吗？" \
        IDNO agenthud_data_kept
      Call un.RemoveAgentHudData
      agenthud_data_kept:
    ${EndIf}
  ${EndIf}
!macroend
