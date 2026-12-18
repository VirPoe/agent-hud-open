; Agent HUD's Windows installer hooks.
;
; The installer and uninstaller themselves are Tauri's NSIS template. These
; hooks add what the template leaves to the product:
;
;   * the components page's agent-integration option records the executable
;     this install accepts client hooks from, and a reinstall that clears the
;     option withdraws it;
;   * the uninstaller lets the app take its hooks, HUD tools and plugins out
;     of the client configuration before the executable goes;
;   * the autostart values the app writes under its own identifier are
;     removed, together with the product's registry keys and app data.
;
; Paths and value names come from the template's own defines, so they follow
; the product name and identifier in tauri.windows.conf.json.

!define AGENTHUD_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define AGENTHUD_PRODUCT_KEY "Software\AgentHUD"
!define AGENTHUD_PRODUCT_VALUE "HookOwner"
; NSIS names a section by its declaration order, not by its identifier. This
; is the third section in the copied template: -WebView2, -Install, then
; "$(AgentIntegrations)". Keep it in step when the template gains a section.
!define AGENTHUD_INTEGRATIONS_SECTION 2

; Agent HUD's data folder is named after the app's identifier on Windows;
; builds before the identifier moved used the earlier name. Both are removed.
Function un.RemoveAgentHudData
  SetShellVarContext current
  RmDir /r "$APPDATA\app.agenthud.windows"
  RmDir /r "$LOCALAPPDATA\app.agenthud.windows"
  RmDir /r "$APPDATA\app.agenthud.next"
  RmDir /r "$LOCALAPPDATA\app.agenthud.next"
FunctionEnd

!macro NSIS_HOOK_POSTINSTALL
  ; The components page's agent-integration option is selected by default.
  ; Selecting it records the executable the app will accept hooks from, so a
  ; fresh install turns client hooks on at first launch; clearing it leaves
  ; hooks unavailable and withdraws an earlier install's permission.
  ${If} ${SectionIsSelected} ${AGENTHUD_INTEGRATIONS_SECTION}
    WriteRegStr SHCTX "${AGENTHUD_PRODUCT_KEY}" "${AGENTHUD_PRODUCT_VALUE}" "$INSTDIR\${MAINBINARYNAME}.exe"
  ${Else}
    DeleteRegValue SHCTX "${AGENTHUD_PRODUCT_KEY}" "${AGENTHUD_PRODUCT_VALUE}"
    DeleteRegKey /ifempty SHCTX "${AGENTHUD_PRODUCT_KEY}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Updating keeps every integration: the same product comes back.
  ${If} $UpdateMode <> 1
    ; The app may hold the client files this step edits.
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

    ; Hooks recorded in the clients belong to this executable and are always
    ; withdrawn; they would otherwise call an executable this uninstall
    ; removes. Plugins, the HUD tools skill, the MCP entries and saved
    ; credentials are the user's choice: asked in the wizard, default yes,
    ; and removed in a silent uninstall so nothing is left behind.
    StrCpy $0 0
    ${If} ${Silent}
      StrCpy $0 1
    ${Else}
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON1 \
        "Also remove Agent HUD's client plugins, MCP entries, HUD tools skill and saved credentials?$\r$\n$\r$\n还要移除 Agent HUD 写入客户端的插件、MCP 配置、HUD 工具技能和已保存的凭据吗？" \
        IDNO agenthud_hooks_only
      StrCpy $0 1
      agenthud_hooks_only:
    ${EndIf}

    ${If} $0 = 1
      ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --uninstall-integrations --all' $1
    ${Else}
      ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --uninstall-integrations' $1
    ${EndIf}
    DetailPrint "Agent HUD integrations removed (exit code $1)"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Launch at login is written by the app on request, under its identifier,
  ; and by earlier builds under the product name. The template removes only
  ; the product name, so all of them are removed here.
  DeleteRegValue HKCU "${AGENTHUD_RUN_KEY}" "${PRODUCTNAME}"
  DeleteRegValue HKCU "${AGENTHUD_RUN_KEY}" "app.agenthud.windows"
  DeleteRegValue HKCU "${AGENTHUD_RUN_KEY}" "app.agenthud.next"

  ; The executable this install accepted hooks from. The uninstaller withdraws
  ; it after the integrations are gone, so no later launch can reinstall them.
  DeleteRegValue SHCTX "${AGENTHUD_PRODUCT_KEY}" "${AGENTHUD_PRODUCT_VALUE}"
  DeleteRegKey /ifempty SHCTX "${AGENTHUD_PRODUCT_KEY}"

  ; The install location and the installer's language are the product's own
  ; registry keys. They go even when the app data is kept, so a later install
  ; is not pointed at a folder this uninstall removed.
  DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
  DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
  DeleteRegKey /ifempty HKCU "${MANUKEY}"
  DeleteRegValue SHCTX "${MANUPRODUCTKEY}" "Installer Language"
  DeleteRegKey /ifempty SHCTX "${MANUPRODUCTKEY}"
  DeleteRegKey /ifempty SHCTX "${MANUKEY}"

  ; The template's checkbox is checked by default, so a normal uninstall
  ; already removes the data. This covers a cleared box: the user is asked,
  ; and a silent uninstall removes it, leaving nothing behind.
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
