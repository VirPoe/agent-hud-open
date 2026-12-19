# Agent HUD for Windows: release, install and uninstall

Agent HUD 1.0.0 for Windows 10/11 (x86_64) ships as a standard NSIS installer:
double-click, choose a folder, next through the wizard, and the app appears in
Settings → Apps with its own uninstall entry. There is no portable archive.

The installer is **unsigned**: this repository has no Windows code-signing
certificate. Windows SmartScreen may warn before the first run; the package
itself still installs and uninstalls as a formal release.

## Files in a release

| File | Meaning |
| --- | --- |
| `Agent HUD_1.0.0_x64-setup.exe` | The NSIS installer (the only artifact users need) |
| `SHA256SUMS` | SHA-256 of the installer |
| `provenance.json` | Product version, source commit, CI run, `signed: false` |

Verify before installing:

```powershell
Get-FileHash -Algorithm SHA256 ".\Agent HUD_1.0.0_x64-setup.exe"
```

## Installing

1. Run `Agent HUD_1.0.0_x64-setup.exe`.
2. **Welcome** → **License** (the repository's `LICENSE`) → **Install location**
   → **Components** → **Start menu folder** → **Installing** → **Finish**.
3. Components carries one option, **Agent integrations (hooks)**, selected by
   default. It lets the installed app register client hooks, which is what
   brings approvals and questions from Claude Code, Codex and DeepSeek Harness
   into the HUD. Clearing it leaves every client's settings untouched; the
   option can only be changed by running the installer again.
4. The installer is per-user: it needs no administrator rights and installs
   into `%LOCALAPPDATA%\Agent HUD` by default. The wizard offers another folder.
5. Finish offers to start Agent HUD and to create a desktop shortcut.

The installer sets up: the app in the install folder, the engine and MCP relay
beside it, a Start menu folder (`Agent HUD`), an optional desktop shortcut, the
Apps-list entry under the current user, and WebView2 (downloaded if missing,
minimum 109.0.1518.0).

### Silent and unattended

NSIS accepts Tauri's flags:

| Flag | Effect |
| --- | --- |
| `/S` | Silent install or uninstall |
| `/P` | Passive progress bar |
| `/D=C:\path` | Install folder, last argument, unquoted |
| `/NS` | Do not create shortcuts |
| `/R` | Run the app after a silent install |
| `/UPDATE` | Update mode: keep app data and integrations |

```powershell
Start-Process -Wait ".\Agent HUD_1.0.0_x64-setup.exe" -ArgumentList '/S','/NS'
Start-Process -Wait "$env:LOCALAPPDATA\Agent HUD\uninstall.exe" -ArgumentList '/S'
```

A silent install takes the default choices, including **Agent integrations**.
A silent uninstall removes the app data and the integrations, so no prompt
blocks an unattended removal.

## Uninstalling

Use Settings → Apps → Agent HUD → Uninstall, or the Start menu's uninstall
entry. Windows shows the standard uninstaller.

The uninstaller:

- stops the app if it is running, then runs
  `Agent HUD.exe --uninstall-integrations` while the executable still exists;
- always removes the client hook entries this install wrote, so no client keeps
  calling a removed executable;
- asks, with **yes** preselected, whether to also remove Agent HUD's client
  plugins, MCP entries, the `customize-agent-hud` skill and saved credentials
  (`--all`); a silent uninstall removes them;
- removes the install folder, the Start menu folder, the desktop shortcut and
  the Apps-list entry;
- removes the autostart values the app may have written under `Agent HUD`,
  `app.agenthud.windows` and `app.agenthud.next`;
- removes the app's hook-owner key (`HKCU\Software\AgentHUD`, including the
  hook-owner value) and the installer's own keys (`HKCU\Software\Agent HUD\Agent HUD`
  with the install location and installer language, plus the empty parent keys);
- asks, with **yes** preselected, whether to delete the app data
  (`%APPDATA%\app.agenthud.windows`, `%LOCALAPPDATA%\app.agenthud.windows`, and
  the earlier `app.agenthud.next` folders); a silent uninstall deletes it.

No installer- or app-written registry value is left behind after a normal
uninstall. Client configuration is only edited where Agent HUD wrote to it.

## Version and updates

The product version is 1.0.0 in the workspace manifest, the Tauri
configuration, the npm packages and the MCP relay. The previous macOS beta
update feeds (`updates/beta.json`, `updates/beta.xml`) were removed: they
described a 0.6.0-beta.5 macOS build, were referenced by no code in this
repository, and contradicted the formal version. This release has no in-app
updater on Windows, and the NSIS installer no longer accepts a downgrade
without an explicit uninstall first (`allowDowngrades: false`).

## Building

### On Windows (release workflow)

`.github/workflows/windows-release.yml` runs on a tag `v1.0.0` (or by hand) and
publishes the installer, `SHA256SUMS` and `provenance.json` to a GitHub
Release. It checks that the tag matches the app version and carries no
pre-release suffix, runs the package checks, TypeScript/MCP tests, Rust clippy
and tests, and then builds with:

```powershell
pnpm install --frozen-lockfile
pnpm run build:windows -- --bundle
```

The installer lands in `target/release/bundle/nsis/`.

### On Linux (cross-build, what this workspace used)

`src/tooling/build-windows-cross.sh` prepares the MSVC headers and libraries
with `cargo-xwin`, makes their case-sensitive copy usable from Linux, and runs
the same Tauri build with `clang-cl`, `lld-link` and NSIS. It needs the
`x86_64-pc-windows-msvc` Rust target, LLVM/clang 19, `nsis`, Node 24, pnpm and
Bun. The script prints the output folder at the end.

## Windows machine acceptance checklist

These need a real Windows machine; a cross-build proves compilation and
packaging, not Windows runtime behavior.

- [ ] Install with default choices; the app starts and Settings → Apps lists
      Agent HUD 1.0.0 with a working Uninstall button.
- [ ] The wizard shows Welcome, License, Folder, Components (integrations
      checked), Start menu, Progress and Finish; no beta/preview/test wording.
- [ ] The Settings window has a native Windows title bar with no empty drag
      band above the sidebar.
- [ ] With **Agent integrations** kept, launch the app and confirm Settings →
      Agent plugins shows client hooks installed for installed clients;
      approvals and questions from a Claude Code session reach the HUD.
- [ ] With **Agent integrations** cleared, a fresh install leaves
      `HKCU\Software\AgentHUD` absent and client settings unchanged.
- [ ] Launch at login writes `HKCU\...\Run\app.agenthud.windows`; uninstall
      removes it.
- [ ] Uninstall interactively: shortcuts, install folder, Apps entry and the
      Run value are gone; app data is asked about and deleted; the hook entries
      are gone from client settings.
- [ ] Uninstall silently (`/S`): no prompt, and the same clean result.
- [ ] Reinstall/upgrade keeps settings, app data and integrations.
- [ ] A downgrade is refused in silent mode.
- [ ] Tray menu, HUD windows on two displays with different scaling, and the
      MCP relay (`--mcp`) work from the installed folder.
- [ ] A folder with spaces and non-ASCII characters installs, starts and
      uninstalls.

## Known limitations in this release

- **Unsigned.** No certificate is available; SmartScreen may warn.
- **3-second display polling.** Windows has no display-change listener yet, so
  the HUD window planner re-measures monitors every three seconds. This is a
  low-cost `EnumDisplayMonitors` pass and was left in place rather than adding
  a message-loop thread that cannot be exercised in this environment.
- **Codex Desktop and Antigravity local service** observers remain Unix-only;
  their sessions are read from logs on Windows, not through those channels.
