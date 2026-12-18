# Agent HUD Windows 首发独立验收审计（只读）

> 审计对象：`agent-hud-open`（Rust + Tauri 2 + React）
> 审计目标：判断「Windows 可完整使用、可发布」是否成立，并给出可执行的验收口径
> 审计方式：**只读**。未修改任何产品代码、配置、CI 或文档正文
> 交付物性质：发布前把关报告。文中「通过标准」是判定条件，不是当前结论
> 审计日期：2026-12-18

---

## 0. 结论速览

**判定：当前状态 No-Go（不可按「标准 Windows 安装包」对外发布）。**

发布阻断项共 7 条（详见 §3）。其中 6 条属于发布工程 / 打包配置 / 文档范围，可以在不改业务代码的前提下解决；1 条（R-06）需要产品决策。

| # | 阻断项 | 性质 |
| --- | --- | --- |
| R-01 | 安装包未签名，CI 产物自述 unsigned | 发布工程 |
| R-02 | 版本号仍是占位 `0.1.0`，无发布通道、无 Windows 更新通道 | 发布工程 |
| R-03 | 卸载后残留开机启动项（Run 值名不一致） | 打包配置（installerHooks） |
| R-04 | 应用数据默认不清理，且无自定义 NSIS 钩子 | 配置 |
| R-05 | 客户端配置/技能/插件残留，指向已删除的 exe | 需文档 + 卸载前检查项 |
| R-06 | 公共版 Windows 不安装客户端 hooks，审批/提问不进 HUD | **产品决策** |
| R-07 | README 仍写「Windows 处于预览、未在真机验证」 | 文档（与发布自相矛盾） |

**两个此前标记的 P0 项（`log_files.rs` 客户端识别硬编码、l10n 全局语言状态）经复核均不构成 Windows 首发阻断**，结论与理由见 §4。

已确认正确的部分（不必返工）：

- Windows 只产 NSIS 安装包，不产便携包 / MSI：`src/apps/desktop/src-tauri/tauri.windows.conf.json:5` 把 `targets` 收窄为 `["nsis"]`，覆盖了基础配置里的 `"all"`（`tauri.conf.json:32`）。
- 按当前用户安装（无需管理员）：`tauri.windows.conf.json:7-9` `installMode: currentUser`。
- 安装目录与数据目录分离，且数据目录名与 Windows 标识符一致：`tauri.windows.conf.json:3`、`src/crates/platform/src/data_folder.rs:20`、`src/crates/platform/src/os/windows/mod.rs:34-39`。
- 引擎与 MCP relay 随包分发并在安装目录内解析：`src/tooling/package-resources.mjs:38-61`、`src/crates/host/src/cli.rs:3-15`。
- 手机共享默认关闭、启动时不监听任何 LAN 端口：`src/crates/share/src/share/worker.rs:78,187`、`src/crates/lan/src/server.rs:102-112`（但仍需 I-10 实测确认）。

---

## 1. 审计范围、依据与边界

### 1.1 已读依据（全部为仓库内路径）

| 关注点 | 依据文件 |
| --- | --- |
| 打包与标识 | `src/apps/desktop/src-tauri/tauri.conf.json`、`tauri.windows.conf.json` |
| CI | `.github/workflows/ci.yml`、`.github/workflows/windows.yml` |
| 版本 | `Cargo.toml:6`、`package.json:4`、`tauri.conf.json:5`、`updates/beta.json:2` |
| 平台实现 | `src/crates/platform/src/os/windows/*`、`src/crates/platform/src/{hooks,local_tools,instance}/*` |
| 宿主 | `src/crates/host/src/{lib.rs,tray.rs,system/windows.rs,shell/windows.rs,screens/windows.rs,hud/*,cli*}` |
| 口径文档 | `docs/platform-builds.md`、`docs/platform-architecture.md`、`src/crates/platform/README.md`、`src/packages/protocol/capabilities.json`、`README.md` |
| 前端 | `src/packages/app/src/**`、`src/packages/hud/src/**` |

### 1.2 NSIS 行为的依据与限制

仓库内**没有**自定义 NSIS 模板或钩子：`tauri.windows.conf.json` 未配置 `nsis.template` / `nsis.installerHooks`，全仓库无 `*.nsi`/`*.nsh`（已 grep 确认）。

因此安装/卸载行为由锁定工具链决定：`@tauri-apps/cli` `2.12.3`（`src/apps/desktop/package.json:22`），其依赖 `tauri-bundler 2.10.3` 的 `installer.nsi` 模板。本文引用的卸载逻辑（`UNINSTKEY`、`DeleteAppDataCheckbox`、Run 键删除、`$APPDATA`/`$LOCALAPPDATA` 清理）来自该模板，属于**待实机复核的预期行为**，不能代替 §2.B 的实际验证。

### 1.3 未做的事

- 未在 Windows 真机运行；未签名、未安装、未卸载。
- 未执行 CI（本环境无 WebView2/MSVC）。
- 不涉及私有产品的 Remote / CloudKit / 订阅、不涉及 `agent-hud-native-open` Swift 参考实现、不涉及 DSH 配置快照仓库。
- 公共版**包含**手机共享（LAN）能力：`agent-hud-share` 是 host 依赖（`src/crates/host/Cargo.toml:21`），`Service::start` 传入 `Some(<数据目录>/local-network)`（`src/crates/host/src/lib.rs:973-979`），共享默认关闭（`src/crates/share/src/share/worker.rs:78,187`）。因此本报告把「开启共享后的配对」列进验收（§2.I 的 I-10/I-11），但按可选能力降级为 S3 风险（R-23/R-24）。

---

## 2. Windows 发布验收清单

### 2.A 安装包形态与来源（「标准 EXE 安装包、非便携包、非测试版」）

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| A-1 | 从发布页下载 `Agent HUD_<version>_x64-setup.exe` | 文件名为 NSIS 安装程序形态；同目录同时提供 `SHA256SUMS` 与发布说明；`Get-FileHash` 与发布值一致 | `windows.yml:53-67` |
| A-2 | 确认无便携包 / 无 MSI / 无 zip | 发布资产中不存在 `*-portable*`、`*.msi`、`*.zip`；Windows 配置只声明 `["nsis"]` | `tauri.windows.conf.json:5` |
| A-3 | 确认版本号是真实发布版本 | 安装包文件名、`DisplayVersion`、发布说明三者一致，且**不是** `0.1.0` 占位值 | `tauri.conf.json:5`、`Cargo.toml:6`、`package.json:4` |
| A-4 | 校验数字签名 | `Get-AuthenticodeSignature` 对安装包、主程序、`uninstall.exe` 三者的 `Status` 均为 `Valid`，且带时间戳 | `tauri.windows.conf.json`（无 `certificateThumbprint`/`signCommand`/`timestampUrl`） |
| A-5 | 从 Internet 下载后直接双击 | 不出现「Windows 已保护你的电脑」；无「未知发布者」提示 | A-4 的推论；`windows.yml:63` 现为 `signed = $false` |
| A-6 | 确认非 beta/预览定位 | 发布页文案、README 状态、`updates/*` 元数据不把该版本称为 preview / unsigned test artifact | `README.md:160`、`docs/platform-builds.md:55-62` |
| A-7 | 校验来源可追溯 | 发布物带 `provenance.json`（commit + run）与 `SHA256SUMS`；`git rev-parse HEAD` 与 provenance 一致 | `windows.yml:53-67` |

签名校验命令（在装有安装包的机器上）：

```powershell
foreach ($f in @(".\Agent HUD_<version>_x64-setup.exe",
                 "$env:LOCALAPPDATA\Agent HUD\Agent HUD.exe",
                 "$env:LOCALAPPDATA\Agent HUD\uninstall.exe")) {
  Get-AuthenticodeSignature $f | Format-List Path,Status,SignerCertificate,TimeStamperCertificate
}
```

---

### 2.B 安装 / 卸载正确性与残留清理（独立章节）

> 本章对应用户追加的硬性要求：**双击一路下一步安装、系统应用列表可见、卸载彻底清理安装目录/快捷方式/注册表项/可清理应用数据，且不是便携包或测试版。**

#### 2.B.0 验收环境矩阵（每格都要跑一遍 B-1…B-16）

| 维度 | 取值 |
| --- | --- |
| 系统 | Windows 11 23H2、Windows 10 22H2 |
| 账户 | 标准用户（非管理员）**必须**；管理员账户另跑一遍 |
| 用户目录 | 含空格、含非 ASCII（如 `C:\Users\张三`）、含中文标点 |
| 系统语言 | 中文（简体）、英文 |
| WebView2 | 已预装 与 完全未预装 两种 |
| 网络 | 联网 与 离线（见 R-09） |
| 显示 | 单屏 100%，双屏混合 DPI 125%/150% |

#### 2.B.1 安装前基线快照（必须留档）

```powershell
$snap = "$env:TEMP\hud-baseline"; New-Item -ItemType Directory -Force $snap | Out-Null
reg export "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall" "$snap\uninstall.reg" /y
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" > "$snap\run.txt" 2>&1
Get-ChildItem "$env:LOCALAPPDATA","$env:APPDATA" -Force |
  Where-Object Name -like "*agent*" | Select-Object FullName |
  Out-File "$snap\appdata.txt"
Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs","$env:USERPROFILE\Desktop" -Filter "Agent HUD*" -ErrorAction SilentlyContinue |
  Select-Object FullName | Out-File "$snap\shortcuts.txt"
Get-ChildItem "$env:USERPROFILE\.claude","$env:USERPROFILE\.codex","$env:APPDATA\Cursor" -Force -ErrorAction SilentlyContinue |
  Select-Object FullName | Out-File "$snap\clients.txt"
```

#### 2.B.2 安装

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| B-1 | 双击安装包，一路「下一步」 | 全程不需要管理员提权（标准用户）；无 UAC 弹窗 | `tauri.windows.conf.json:8` |
| B-2 | 到达完成页并勾选运行 | 安装目录为 `%LOCALAPPDATA%\Agent HUD`，内含 `Agent HUD.exe`、`uninstall.exe`、`resources\agent-hud-engine.exe`、`resources\agent-hud-mcp.exe` | NSIS 模板 `installMode=currentUser`；`package-resources.mjs:45-61`、`cli.rs:8-14` |
| B-3 | 查看「设置 → 应用 → 已安装的应用」 | 存在「Agent HUD」，发布者、版本、图标正确；「卸载」可用 | NSIS 模板写 `UNINSTKEY`、`DisplayIcon`、`DisplayVersion` |
| B-4 | 查看开始菜单与桌面 | 开始菜单有「Agent HUD」快捷方式；桌面快捷方式按安装向导选项出现；图标非空白 | NSIS 模板 shortcuts 段 |
| B-5 | 安装向导语言 | 中文系统看到中文向导（或至少提供语言选择），不是英文 | 见 R-08（当前未配置 `languages`） |
| B-6 | 未预装 WebView2 的机器 | 安装器自动装好 WebView2 并成功启动；联网状态下无失败 | `tauri.windows.conf.json:10` |
| B-7 | 同一账户重复运行安装包（覆盖安装） | 走升级路径而不是并存两份；旧版文件被替换；设置与应用数据保留 | NSIS 模板 `CheckIfAppIsRunning` + `/UPDATE` |
| B-8 | 安装目录路径含空格/中文用户名 | B-1…B-4 全部仍然成立 | `docs/platform-builds.md:71-74` |

#### 2.B.3 卸载

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| B-9 | 从「已安装的应用」卸载 | 卸载器是 `uninstall.exe`（签名有效），能正常启动 | A-4 |
| B-10 | 卸载时应用正在运行 | 卸载器提示先退出并阻止删除，不产生半删状态 | NSIS 模板 `CheckIfAppIsRunning` |
| B-11 | 完成卸载（**复选框「Delete app data」两种状态各跑一次**） | 见 B-13/B-14 的残留表 | NSIS 模板 `DeleteAppDataCheckbox` |
| B-12 | 卸载后检查文件系统 | `%LOCALAPPDATA%\Agent HUD` 不存在；`uninstall.exe` 不存在；无 `$INSTDIR` 残留 | NSIS 模板 Uninstall 段 |
| B-13 | 卸载后检查注册表 | 见下表「必须消失」清单全部命中 | 下表 |
| B-14 | 卸载后检查快捷方式与应用列表 | 开始菜单、桌面、任务栏固定项均消失；「已安装的应用」中无 Agent HUD | NSIS 模板 shortcuts 段 |

**注册表检查命令（逐条执行并记录输出）**

```powershell
# 1) 应用列表项（必须消失）
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Agent HUD"

# 2) 开机启动项（必须消失；当前实现预期不通过，见 R-03）
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "app.agenthud.windows"
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "Agent HUD"

# 3) 安装位置/制造商键（勾选删除应用数据时必须消失）
reg query "HKCU\Software\Agent HUD" /s

# 4) 安装器语言键（勾选删除应用数据时必须消失）
reg query "HKCU\Software\Agent HUD\Agent HUD" /v "Installer Language"
```

**文件与目录检查命令**

```powershell
Test-Path "$env:LOCALAPPDATA\Agent HUD"                 # 安装目录：必须 False
Test-Path "$env:LOCALAPPDATA\app.agenthud.windows"      # 应用数据+WebView2：勾选删除数据后必须 False
Test-Path "$env:APPDATA\app.agenthud.windows"           # 同上
Test-Path "$env:LOCALAPPDATA\app.agenthud.next"         # 旧版遗留目录：见 R-26
Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" -Filter "Agent HUD*" -Recurse
Get-ChildItem "$env:USERPROFILE\Desktop" -Filter "Agent HUD*"
Get-StartApps | Where-Object Name -like "Agent HUD*"
```

**残留判定表（B-11 的核心通过标准）**

| 残留对象 | 未勾选「Delete app data」 | 勾选「Delete app data」 | 判定 |
| --- | --- | --- | --- |
| `%LOCALAPPDATA%\Agent HUD`（安装目录） | 必须删除 | 必须删除 | 硬性 |
| `uninstall.exe` | 必须删除 | 必须删除 | 硬性 |
| `HKCU\…\Uninstall\Agent HUD` | 必须删除 | 必须删除 | 硬性 |
| 开始菜单 / 桌面快捷方式 / 任务栏固定 | 必须删除 | 必须删除 | 硬性 |
| `HKCU\…\Run` 值 `app.agenthud.windows` | **必须删除**（当前预期失败，R-03） | **必须删除** | 硬性 |
| `%LOCALAPPDATA%\app.agenthud.windows`（含 `ingestion.sqlite`、WebView2 配置、前端 localStorage） | 允许保留，但必须写进卸载页说明与发布说明 | 必须删除 | 允许保留需明示 |
| `%APPDATA%\app.agenthud.windows` | 同上 | 必须删除 | 允许保留需明示 |
| `HKCU\Software\Agent HUD`（安装位置 + 安装器语言） | 允许保留 | 必须删除 | 允许保留需明示 |
| `%LOCALAPPDATA%\app.agenthud.next`（历史遗留名，`data_folder.rs:24`） | 允许保留 | 允许保留（模板不覆盖） | 需在发布说明声明 |
| 客户端配置（`~/.claude.json`、`~/.codex/config.toml`、Cursor/DSH/Antigravity 设置）与 `customize-agent-hud/SKILL.md` | **不被清理**（见 R-05） | **不被清理** | 必须在文档中给出手工清理步骤 |
| Claude 插件（`claude plugin install` 安装物）与 DSH 插件行（`cordis.patch.yml`） | **不被清理** | **不被清理** | 同上 |
| Windows 凭据管理器中的 `Agent HUD/<hash>`（仅在用户配对过手机后存在） | **不被清理**（见 R-23） | **不被清理** | 需在发布说明/卸载页提示手工删除 |

**判定口径（必须写进发布说明）**：卸载默认保留用户数据（会话记录、token 账本、HUD 布局），只有用户勾选「Delete app data」才整体删除。「彻底清理」是否达标，以「安装目录 + 快捷方式 + 卸载注册项 + Run 启动项必删；应用数据按勾选删除；客户端内 Agent HUD 写入的配置/技能/插件列为手工清理项」为准。

#### 2.B.4 卸载后的可恢复性

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| B-15 | 卸载后（不删数据）重新安装 | 旧设置、HUD 布局、会话历史自动恢复，无需人工迁移 | `src/crates/platform/src/data_folder.rs:31-41`（`resolve` 按 `instance.lock` 判定目录）、`src/crates/core/src/database/mod.rs:309` |
| B-16 | 卸载后重启系统 | 无任何开机自启报错；任务管理器「启动应用」中无 Agent HUD 条目 | B-13 + R-03 |

---

### 2.C 窗口与面板

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| C-1 | 首次启动 | 出现 Settings 窗口，尺寸 960×720、居中、最小 880×560；不因 DPI 变小/塌陷 | `tauri.conf.json:14-25` |
| C-2 | 观察窗口标题栏 | **只有一个标题栏**，无「原生标题栏 + 空白拖拽带」重复（当前预期不通过，见 R-12） | `tauri.conf.json:18-19`、`settings.css:451-454` |
| C-3 | 拖动窗口 | 顶部拖拽区可拖动；拖拽区不遮挡可点击控件 | `App.tsx:817,875` |
| C-4 | 打开 Statistics 窗口 | 独立窗口正常出现，可拖动、可关闭、再次打开位置合理 | `lib.rs:798-826` |
| C-5 | 关闭 Settings 后从托盘重开 | 窗口重新出现且可交互；不出现两个 Settings | `lib.rs:663-700` |
| C-6 | 四个页面（Settings/Statistics/Sessions/会话详情）滚动 | 滚动条为 Windows 形态、不重叠内容（前端对 Windows 有专门滚动样式） | `HoverPanel.tsx:304-312`、`HUDExpandedSurface.tsx:374-383` |
| C-7 | 中英文界面切换后 | 各页面无截断、无英文残留、无中文溢出 | `App.tsx:203`、`format-context.tsx` |

### 2.D HUD 三种模式

三种模式：**刘海（Notch）**、**简约（Simple）**、**动态（Dynamic/logos）**（`src/packages/app/src/settings/display/HUDSection.tsx:62-64`）。

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| D-1 | 刘海模式 | 顶部出现替代「刘海条」；无真实刘海时不报错、不空白；hover 弹出面板正常 | `HUDSection.tsx:31-33`、`hud/windows.rs:80-105` |
| D-2 | 简约模式 | 图标排布、大小/间距滑杆即时生效；切到简约后光晕设置隐藏 | `HUDSection.tsx:80-95`、`GlowSection.tsx:8` |
| D-3 | 动态模式 | logo 逐个显示、光晕渲染正常；关闭「显示 logo」后仍可用 | `HUDSection.tsx:116-140` |
| D-4 | 三模式来回切换 | 切换后窗口尺寸/位置正确，无残影、无交互失效 | `hud/mod.rs:339-400` |
| D-5 | hover 穿透 | HUD 主体区域鼠标穿透到下层窗口；只有可交互区拦截点击 | `hud/generic.rs:51-61`、`hud/mod.rs:440` |
| D-6 | 边缘拖拽 | 按住 HUD 可拖动，位置保存；重登后位置保持 | `hud/windows.rs:17-19`、`drag.rs` |
| D-7 | HUD 内展开面板 | 展开、滚动、点击卡片（会话/额度）均正常；展开状态可收合 | `HUDExpandedSurface.tsx` |
| D-8 | 权限/提问卡片 | 无 hooks 时**不出现**（预期行为）；有 DeepSeek Harness 插件时出现并可作答 | 见 F-5/R-06 |
| D-9 | 屏幕缩放 125%/150% | HUD 尺寸与位置按物理像素正确，不越界、不模糊错位 | `hud/windows.rs:13-15`、`hud/windows/displays.rs:143-186` |
| D-10 | 「所有工作区可见」 | 文档声明不支持时应给出可理解的表现（不崩溃、不重复窗口） | `hud/windows.rs:82` |

### 2.E 托盘

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| E-1 | 首次启动后看托盘 | 托盘图标出现，非空白/非问号；提示文本为「Agent HUD · highest usage」 | `tray.rs:85-94` |
| E-2 | 左键单击托盘 | 弹出菜单（`show_menu_on_left_click(true)`），不是双击才有 | `tray.rs:94` |
| E-3 | 菜单内容 | 有各 agent 的额度/余额行、Statistics…、Refresh data、Settings…、Quit；无额度时显示占位（`—`/「暂无额度读数」） | `tray.rs:288-388` |
| E-4 | 菜单项动作 | Settings… 打开设置；Statistics… 打开统计；Refresh data 真的有新读数；Quit 正常退出进程 | `tray.rs:95-104` |
| E-5 | 中英文菜单 | 菜单与提示随语言设置切换 | `tray.rs:151,291` |
| E-6 | 隐藏托盘图标设置 | 关闭后图标消失；再次开启后恢复（不丢菜单状态） | `tray.rs:283` |
| E-7 | Explorer 重启（任务管理器 → 重启 Windows 资源管理器） | 托盘图标自动恢复，菜单可用（Windows 常见坑） | `lib.rs:989` 启动期依赖 |
| E-8 | 高 DPI / 浅色深色主题 | 图标在浅色/深色任务栏均可见（图标为自绘 RGBA） | `tray.rs:423` |

### 2.F 多屏与显示变化

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| F-1 | 双屏（同 DPI） | 每屏各自 HUD，布局独立保存 | `hud/windows.rs:88-91`、`plans.rs` |
| F-2 | 双屏（混合 DPI） | 各屏 HUD 位置正确，跨屏拖动不跳变 | `hud/windows/displays.rs:143-169` |
| F-3 | 两屏不同顺序重启 | 关掉 HUD 后改变显示器排列与枚举顺序，重启：布局跟随各自显示器（设备路径），不串屏 | `hud/windows/displays.rs:1-2,201-216` |
| F-4 | 断开/重接显示器 | 3 秒内 HUD 回到正确屏幕（当前为轮询，不是 WM_DISPLAYCHANGE） | `screens/windows.rs:1-10` |
| F-5 | 镜像显示 / 远程桌面 | 不崩溃；以会话级标识处理（可能出现布局不持久，属已知限制） | `hud/windows.rs:83`、`displays.rs:218-231` |
| F-6 | 分辨率与缩放切换 | HUD 自动适配，不需要手动重启应用 | F-4 同源 |
| F-7 | 独占全屏游戏 | 不保证覆盖（文档已声明）；退出全屏后 HUD 恢复，不残留在最前 | `hud/windows.rs:83,101` |

### 2.G Agent 数据采集

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| G-1 | 无任何客户端的新机器 | 应用可启动，显示「没有启用的模型」/空态，不崩溃、不报错弹窗 | `tray.rs:292-300` |
| G-2 | `--demo` 冒烟 | 用样例数据完整展示 HUD/统计/会话，作为后续真机对比基线 | `host/src/demo.rs:12-16` |
| G-3 | Claude Code CLI 真实会话 | 会话出现在列表；token 逐轮增长；HUD 活动状态与「最近活动」符合实际 | `core/src/log_files.rs:322-336` |
| G-4 | Codex CLI 真实会话（`%USERPROFILE%\.codex`） | 同上；压缩 rollout（`.jsonl.zst`）也能读 | `log_files.rs:336-340` |
| G-5 | Codex Desktop（Microsoft Store 安装） | 能识别安装、能读取额度；额度未就绪时显示 `--`，读到后替换 | `platform/README.md:17`、`docs/platform-builds.md:66-69` |
| G-6 | Cursor / DeepSeek Harness 会话 | 会话与 token 正常；Harness 的 `session.vN.jsonl` 可读 | `log_files.rs:341-349` |
| G-7 | GitHub Copilot（已装 gh 并登录） | 在同意门之后能读到 `gh:github.com:` 凭据并显示额度；未登录时明确提示缺失而不是猜测 | `platform/src/os/windows/secrets.rs:12-17` |
| G-8 | 未安装的客户端 | 在设置里显示为「未检测到」，不得伪造额度或显示 0 | `platform/architecture` 文档口径 |
| G-9 | 隐藏/禁用的来源 | 用户关闭的来源不出现在 HUD 与托盘；重新开启后恢复 | `presentation/rules.rs:324`、`SourcesSettings.tsx` |
| G-10 | 采集不并发 | 同时有会话与额度读取时，采集保持串行（无 CPU 尖峰、无 DB 锁错误） | `CONTRIBUTING.md:35` |
| G-11 | 日志被截断/轮转 | 截断后继续正确计数，不重复计 token（去重按事件标识） | `core/src/log_files.rs` 事件身份 |

### 2.H MCP

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| H-1 | 安装目录内资源存在 | `resources\agent-hud-mcp.exe` 与 `resources\agent-hud-engine.exe` 都存在 | `mcp_clients.rs:126-127` |
| H-2 | 用 Settings 给出的 PowerShell 命令注册到 Claude Code | 客户端加入 `agent-hud` 服务器；重启客户端后工具列表出现 `hud_*` 工具 | `system/windows.rs:66-75`、`mcp_clients.rs:98-119` |
| H-3 | 注册到 Codex | 同上，且 `config.toml` 中出现 `agent-hud` 条目 | `mcp_clients.rs:59-88` |
| H-4 | 通过 npm `.cmd` 垫片安装的客户端 | 能正确调用（`taskkill /T` 结束子进程；`.exe/.cmd/.bat` 候选） | `system/windows.rs:56-62,85-98` |
| H-5 | 调用 `hud_capabilities` | 返回的平台能力与本机一致（含 Windows 上 `all_workspaces: unsupported` 等） | `hud/windows.rs:80-105` |
| H-6 | 调用工具改 HUD 布局 | 修改生效、可撤销；越权字段被拒绝 | `presentation/app_rules.rs` |
| H-7 | 连接时无控制台窗口闪出 | 全程无黑色 cmd 窗口 | `cli/windows.rs:13,24` |
| H-8 | 应用未运行时调用工具 | 明确报「应用未运行/通道不可用」，不挂起不超时崩溃 | `local_tools/windows.rs:20-31`（40s 上限） |
| H-9 | 从客户端移除 Agent HUD 服务器 | 客户端配置干净移除；技能 `customize-agent-hud` 一并移除 | `mcp_clients.rs:98-119`、`hud_tools/skill.rs:1,16` |
| H-10 | 校验 `AGENTHUD_MCP_PARENT` 归属 | Harness 等客户端能被正确识别为调用方（会话归属正确） | `cli/windows.rs:15-28` |

### 2.I 设置与语言

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| I-1 | 中文系统首次启动 | 界面默认中文（`GetUserDefaultUILanguage` 主语言 ID 判定） | `shell/windows.rs:21-24` |
| I-2 | 英文系统首次启动 | 界面默认英文 | 同上 |
| I-3 | 手动切换语言 | UI、Core 生成的文案（状态/原因/提示）、托盘菜单、HUD 卡片文字一致切换 | `l10n/src/lib.rs:26-42`、`snapshot.rs:205` |
| I-4 | 切换语言后重新打开各窗口 | 无「部分窗口仍是旧语言」 | 同上 |
| I-5 | 系统显示语言改变后重启应用 | 语言跟随新系统语言 | `lib.rs:858` |
| I-6 | 设置项持久化 | 外观、语言、HUD 布局、来源开关、启动项在重启后保持 | `use-hud-config.ts`、Core settings |
| I-7 | 「开机启动」开关 | 打开后写入 `HKCU\…\Run` 值名 `app.agenthud.windows`；关闭后删除；重登生效 | `system/windows.rs:4,24-41` |
| I-8 | 首次运行不自动注册开机启动 | 未勾选时 Run 键下无该值 | `system/windows.rs:49-52` |
| I-9 | Agent 插件页 | 列出各客户端插件；安装/移除有明确结果；无权限/路径不满足时给出可读原因 | `host/src/claude_plugin.rs`、`deepseek_plugin/mod.rs` |
| I-10 | 手机共享（默认关闭） | 首次启动**不监听**任何 LAN 端口（`netstat -ano \| findstr <PID>` 无 TCP 监听）；设置里开关为关；不写任何凭据 | `src/crates/share/src/share/worker.rs:78,187`、`src/crates/lan/src/server.rs:102-112` |
| I-11 | 开启手机共享（可选能力） | 出现 Windows 防火墙提示；允许后手机可配对读取额度/用量；关闭开关后端口关闭、授权被撤回；拒绝防火墙时给出可读失败而不是静默无响应 | `share/os/windows.rs:9-11`、`lan/src/credentials/credential_windows.rs:17-24`、`docs/platform-architecture.md:165` |

### 2.J 启动、退出、单实例

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| J-1 | 冷启动到可用 | Settings 可见、HUD 出现、托盘出现；无 UAC、无错误弹窗 | `lib.rs:913-1000` |
| J-2 | 首次启动时长 | 记录冷启动秒数作为基线；重复启动不显著变慢（无全量重扫） | `log_files.rs` 增量/对账机制 |
| J-3 | 再次双击同一个 exe | 不产生第二个进程；已运行的 Settings 被前置（不弹「已有一个在运行」的阻塞提示） | `instance/windows.rs:18-47`、`instance/mod.rs` |
| J-4 | 从托盘 Quit 退出 | 进程完全退出，HUD/托盘/统计窗口全部消失；无残留后台进程 | `tray.rs:101` |
| J-5 | 退出后重开 | 会话与账本连续，不重复读全量、不丢未落库数据 | `database/mod.rs:295-310` |
| J-6 | 两个不同账户同时运行 | 各自的 HUD 与数据目录互不干扰（每用户一套） | `data_folder.rs` + `instance` |
| J-7 | 崩溃恢复 | 强杀进程后重启，数据库未损坏（WAL 正常回放） | `ingestion.sqlite-wal`（`database/mod.rs:403`） |
| J-8 | 退出时通道清理 | hooks/本地工具通道关闭，不留下无法连接的命名管道 | `lib.rs:1043` 附近 |

### 2.K 稳定性与性能（首发最低要求）

| 编号 | 步骤 | 通过标准 | 依据 |
| --- | --- | --- | --- |
| K-1 | 空闲 30 分钟 | 进程 CPU 平均 < 2%，内存无持续增长 | `hud/input.rs:230-234`（16/32/500ms 轮询） |
| K-2 | HUD 全开 + 4 屏 | 交互不卡顿；hover 弹出 < 200ms | 同上 |
| K-3 | 会话很多（>200 个） | 列表滚动与统计页可用，无卡死 | `use-sessions.ts`、SQLite 查询 |
| K-4 | 睡眠唤醒 / 锁屏解锁 | HUD 与托盘恢复，采集继续 | `screens/windows.rs`、`coordinator` |

---

## 3. 风险清单（按严重度）

> 严重度：**S1 = 阻断发布**；**S2 = 发布前应修**；**S3 = 可带病发布但必须写进发布说明**；**S4 = 低，记录即可**

### S1 阻断发布

**R-01 安装包未签名，「标准可发布」不成立**
- 依据：`tauri.windows.conf.json` 的 `bundle.windows` 只有 `nsis.installMode` 与 `webviewInstallMode`，没有 `certificateThumbprint` / `signCommand` / `timestampUrl` / `digestAlgorithm`；`windows.yml:63` 明写 `signed = $false`；产物名 `agent-hud-open-windows-x86_64-unsigned`（`windows.yml:70`）。
- 影响：SmartScreen 拦截、企业环境无法静默部署、与「不能是测试版」直接冲突。
- 建议：接 EV/OV 代码签名证书 + RFC3161 时间戳；对 `Agent HUD.exe`、`uninstall.exe`、安装包三者都签名；CI 增加 `signtool verify /pa` 步骤。
- 判定：A-4/A-5 通过前不得对外发布。

**R-02 版本号是占位值，且没有 Windows 发布/更新通道**
- 依据：`tauri.conf.json:5`（`0.1.0`）、`Cargo.toml:6`、`package.json:4`；而仓库内更新元数据是 `updates/beta.json:2` 的 `0.6.0-beta.5`，其 `platforms` 只有 `darwin-aarch64` / `darwin-x86_64`（无 Windows 键）。`.github/workflows/` 只有 `ci.yml`、`windows.yml`，**没有 release 工作流**。`src/packages/protocol/capabilities.json:57-60` 自述「Platform signing, installers, updater feeds and release qualification are not complete」。设置页 `UpdatesPane.tsx:16-24` 写死「这个版本不会自动更新」。
- 影响：安装包与应用列表显示 `0.1.0`，无法与 macOS 版本体系对齐；用户装完不知道后续怎么升级；发布页也没有可引用的 release notes。
- 建议：发布前确定 Windows 版本号策略（建议与产品线统一为 `0.6.x` 系），把版本号单一来源改为构建注入；新增 tag 触发的 release 工作流（构建 → 签名 → 计算 SHA256 → 上传 Releases → 写 release notes）；明确「首发不支持应用内更新，需手动下载覆盖安装」并写进说明；如要支持自动更新，需引入 updater 插件与 Windows 清单（本次不扩范围）。
- 判定：A-3/A-6 通过。

**R-03 卸载残留开机启动项（值名不一致）**
- 依据：应用写入 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`，值名 = 应用标识符：`src/crates/host/src/system/windows.rs:4`（键路径）、`:24-29`（`set_login(identifier)`）、`src/crates/host/src/lib.rs:914`（`System::new(app.config().identifier)` → `app.agenthud.windows`，`tauri.windows.conf.json:3`）。NSIS 卸载段删除的是 `DeleteRegValue HKCU "…\Run" "${PRODUCTNAME}"`，`PRODUCTNAME = "Agent HUD"`（`tauri.conf.json:3`）。
- 影响：用户若开启过「开机启动」，卸载后 `Run` 下仍留 `app.agenthud.windows → "…\Agent HUD.exe"`；重启后系统尝试启动已删除的程序，任务管理器「启动应用」里留一条废项。
- 建议：不动业务代码，用 `nsis.installerHooks` 的 `NSIS_HOOK_POSTUNINSTALL` 追加删除 `app.agenthud.windows` 这个值（同时保留模板自带的 `Agent HUD` 值删除）；并在 B-13 中固定验证。
- 判定：B-13 第 2 条通过。

**R-04 应用数据默认不清理，且仓库没有自定义 NSIS 模板**
- 依据：`tauri.windows.conf.json` 无 `nsis.template`/`nsis.installerHooks`；仓库无 `*.nsi`/`*.nsh`。锁定模板（bundler 2.10.3 `installer.nsi`）中应用数据删除**仅在用户勾选「Delete app data」** 时执行，且只删 `$APPDATA\${BUNDLEID}` 与 `$LOCALAPPDATA\${BUNDLEID}`；`${BUNDLEID}` = `app.agenthud.windows`。历史目录 `app.agenthud.next` 不在范围（`data_folder.rs:24`）。
- 影响：不勾选时数据目录整体留下（含 SQLite 账本、WebView2 缓存、localStorage）；若产品承诺「彻底清理」而不作说明，属于用户预期落差。
- 建议：把「Delete app data」写进卸载页说明（模板已提供复选框）；发布说明中写明保留/删除的边界；如要强制清理，用 `installerHooks` 显式 `RmDir /r` 两个目录并处理占用文件。
- 判定：B-11/B-13/B-14 与残留判定表一致且发布说明写明。

**R-05 客户端侧残留：配置、技能、插件不会被卸载清理**
- 依据：Settings 的 HUD 工具安装会写 Claude Code `.claude.json`、Codex `config.toml`、Cursor/DeepSeek/Antigravity 配置（`src/crates/host/src/mcp_clients.rs:53-89,98-119`），并写 `<client skills>/customize-agent-hud/SKILL.md`（`src/crates/platform/src/hud_tools/skill.rs:1,16`）；启动时还会「把已有服务器的技能更新到最新」（`mcp_clients.rs:1-5`）。Claude 插件通过 `claude plugin install` 安装（`host/src/claude_plugin.rs:1-8`），DSH 插件写 `cordis.patch.yml` 一行（`platform/src/deepseek_plugin/mod.rs:6-13,44-51`）。
- 影响：卸载后这些条目仍指向 `%LOCALAPPDATA%\Agent HUD\Agent HUD.exe`（已删除）→ 客户端启动时报「MCP server failed」；技能/插件也留在客户端目录，用户难以自行定位。
- 建议：不改客户端配置格式；在卸载向导或发布说明给出「卸载前先在设置里移除 HUD 工具/插件」的检查项；B-11 前后各记录一次客户端配置 diff。
- 判定：发布说明含手工清理步骤，且验收记录证明「先移除再卸载」路径干净。

**R-06 公共版 Windows 不安装客户端 hooks → 审批/提问不聚合（需产品决策）**
- 依据：`src/crates/platform/README.md:48`「public `agent-hud-open` desktop … `canonical_executable` is `None` and client-hook installation is unavailable, including in its NSIS package」；`platform/src/hooks/install.rs:39` 直接拒绝安装；Codex Desktop 观察器在 Windows 为空实现（`platform/src/clients/codex/desktop_windows.rs:1-31`，`daemon_tui_origin` 返回 `None`）；Antigravity 权限观察器/控制 Windows 不支持（`platform/README.md:50`）。可用的只剩 DeepSeek Harness 的插件通道（`platform/src/deepseek_plugin/mod.rs:1-18`，走文件而非管道）。
- 影响：产品主打的「审批与提问聚合」在 Windows 公共版上对 Claude Code / Codex / Cursor 等**不生效**；HUD 只剩额度、token、会话浏览。
- 建议：由产品明确首发范围二选一：(a) 接受「Windows 首版不含客户端审批聚合」并写进 README 与发布说明；(b) 让公共版也能委派固定安装路径（`HostOptions.canonical_executable`，`host/src/lib.rs:828-830`）从而启用 hooks。技术上 (b) 的入口已存在（`runtime/src/lib.rs:225-231`），属产品策略而非架构改造。
- 判定：发布说明与 README 的能力描述一致，且验收人按该口径判定 D-8/G-3。

**R-07 文档与定位仍是「预览 / 未签名测试产物」，与「可发布」自相矛盾**
- 依据：`README.md:160`「macOS today; Windows and Linux in preview … neither has been verified on real machines yet」；`README.md:196`；`docs/platform-builds.md:55-62`「These are unsigned test artifacts, not a published release」；`docs/platform-builds.md:41`「interactive Windows machine acceptance remains separate」。
- 影响：即便安装包做对了，首页与文档仍在告诉用户「别当正式版用」。
- 建议：发布同一批次更新 README 状态、`docs/platform-builds.md` 的 Windows 段、以及发布说明；把「Windows 已知限制」单列一节（R-08/R-10/R-11/R-12 等）。
- 判定：A-6 通过。

### S2 发布前应修

**R-08 安装/卸载向导只有英文**
- 依据：`tauri.windows.conf.json` 未配置 `nsis.languages`（默认 `["English"]`），也未配置 `displayLanguageSelector`；工具链内已自带 `SimpChinese.nsh`（bundler 2.10.3 `nsis/languages/`）。
- 影响：中文用户看到英文安装向导，与「面向中文用户的可发布产品」不匹配。
- 建议：加 `languages: ["SimpChinese", "English"]` 与 `displayLanguageSelector: true`，并在 B-5 验证。

**R-09 安装依赖联网（WebView2 引导下载）**
- 依据：`tauri.windows.conf.json:10` `webviewInstallMode: { type: "downloadBootstrapper" }`。
- 影响：离线、企业内网、代理受限环境安装失败；B-6 在离线格必然不通过。
- 建议：若要覆盖离线场景，改 `offlineInstaller`（包体增大）；否则在下载页明确「安装需联网」。

**R-10 允许降级安装**
- 依据：Tauri `WindowsConfig.allowDowngrades` 默认 `true`，配置未覆盖。
- 影响：旧版本安装包可覆盖新版本，回滚无提示，用户可能「越装越旧」。
- 建议：发布后设 `allowDowngrades: false`。

**R-11 显示变化靠 3 秒轮询；无 WM_DISPLAYCHANGE**
- 依据：`src/crates/host/src/screens/windows.rs:1-10`（注释直说未实现，`POLL = Some(3s)`）；`hud/windows.rs:82-83,100-101`（`all_workspaces: "unsupported"`、`keyboard_handoff: false`、`fullscreen_overlay: "not_guaranteed"`）。
- 影响：插拔显示器/改分辨率后 HUD 最长 3 秒错位；独占全屏、虚拟桌面行为不保证。
- 建议：首发接受并写进说明；后续用 `WM_DISPLAYCHANGE` 适配器替换轮询。

**R-12 设置窗口会用「原生标题栏 + 空白拖拽带」**
- 依据：`tauri.conf.json:18-19` 的 `titleBarStyle: "Overlay"`、`hiddenTitle: true` 经 Tauri 配置 schema 确认**只对 macOS 生效**（"The style of the macOS title bar"、"sets the window title to be hidden on macOS"），`decorations` 默认 `true`；前端仍在侧栏顶部留 44px 拖拽空白（`src/packages/app/src/settings/settings.css:451-454`，`App.tsx:817`）。
- 影响：Windows 上出现系统标题栏 + 一条 44px 空白带，观感像未完成。
- 建议：按平台调整（Windows 上 `decorations: false` + 自绘标题栏，或前端在 Windows 收起 44px 空白）；不要动 macOS 分支。

**R-13 无全局快捷键**
- 依据：`src/crates/host/src/shell/windows.rs:1-2,4`（`install` 空实现，注释说明用托盘代替 ⌘⌥H）。
- 影响：只能从托盘进设置；若发布说明提到快捷键即与实现不符。
- 建议：写进已知限制，或不提快捷键。

**R-14 CI 覆盖缺口**
- 依据：`.github/workflows/windows.yml` 只跑 `check:platform`/`check:packages`/`check:clients`/`check:test-paths`/`typecheck`/`test:ts`/`test:mcp`/clippy/cargo test，再打包上传；**未跑** `test:plugins`（`package.json:29` 定义的 `src/crates/platform/src/deepseek_plugin/*.test.mjs`）、**未跑** `parity-ledger --check`（只存在于 `package.json:17` 的 `check` 里）、**未做**安装/卸载冒烟（没有 install → launch → uninstall 步骤）。`ci.yml` 同样缺 `test:plugins`。
- 影响：DeepSeek 插件（Windows 上唯一可用的审批通道）测试零覆盖；安装链路只能靠人工。
- 建议：Windows workflow 增加 `pnpm run test:plugins`、`node src/tooling/parity-ledger.mjs --check`；发布工作流增加「静默安装到临时目录 → 启动 → 卸载 → 断言无残留」冒烟（配合 §2.B 的命令）。

**R-15 托盘创建失败会中断启动**
- 依据：`src/crates/host/src/lib.rs:989` `tray::install(app)?;`（错误用 `?` 上抛，setup 失败即启动失败）。
- 影响：托盘相关系统异常（Explorer 重启中、图标资源异常）可能让应用整体起不来，且用户没有降级路径。
- 建议：实测 E-7；若确有风险，改为「托盘失败仅记录并继续运行」（属代码小改，不在本次审计执行）。

### S3 可带病发布，但必须写进说明

**R-16 l10n 全局状态导致部分子进程文案恒英文 / 系统语言改动需重启**
- 依据：`src/crates/l10n/src/lib.rs:13-14`（两个 `AtomicBool`）、`:17-19`（`set_system_chinese`）；`src/crates/host/src/lib.rs:844-848`（`cli::entry` / `hooks::entry` 在语言设置之前返回）与 `:858`（才调用 `set_system_chinese`）。
- 影响：MCP relay 与 hook 子进程输出的提示在中文系统上仍是英文；运行中改 Windows 显示语言需重启应用。
- 建议：首发接受；低成本补丁 = 把 `set_system_chinese` 提到 `cli::entry`/`hooks::entry` 之前。

**R-17 共享代码里混排多平台路径**
- 依据：`src/crates/host/src/mcp_clients.rs:28-45` 同时列 `/opt/homebrew/bin`、`/usr/local/bin` 与 `APPDATA\npm`；`docs/parity/c09-app-settings.md:222` 已记录。
- 影响：Windows 侧靠 `system::cli_candidates` 过滤后可用，但属边界债务，容易在后续改造中被误用。
- 建议：记录，不在发布前重构。

**R-18 HUD 顶部间距按「24pt 菜单栏」的名义值计算**
- 依据：`src/crates/host/src/hud/generic.rs:91` 固定 `menu_bar_height: 24.0`；`hud/mod.rs:424` 透传给前端。
- 影响：Windows 无菜单栏，顶部靠边的 HUD 可能与任务栏/窗口边缘间距偏大或偏小。
- 建议：D-1/D-9 目视确认，若有偏差按视觉验收记录。

**R-19 `--demo` 出于发布版**
- 依据：`src/crates/host/src/demo.rs:12-16`；`host/src/lib.rs:850-858`。
- 影响：用户可用样例数据启动，可能误认为真实数据。
- 建议：保留（对验收有用），但发布说明提及；或按产品口径决定是否在 release 构建中遮蔽。

**R-23 手机配对写入的凭据卸载后残留**
- 依据：`src/crates/share/src/share/os/windows.rs:9-11`（Windows 用 Credential Manager）；`src/crates/lan/src/credentials/credential_windows.rs:17-24`（target 为 `Agent HUD/<sha256>`，`CRED_PERSIST_LOCAL_MACHINE`）；NSIS 模板不涉及凭据管理器。
- 影响：用户若配对过手机，卸载后「控制面板 → 凭据管理器 → Windows 凭据」仍留 `Agent HUD/…` 条目，属不可见的残留。
- 建议：在卸载说明或发布说明给出清理路径；若要自动清理，需 `installerHooks` 调用 `cmdkey /delete`（需枚举目标名，复杂度较高，不建议首发做）。

**R-24 Windows 上 LAN 配对与防火墙可达性未验收**
- 依据：`docs/platform-architecture.md:161-165`「LAN pairing and firewall reachability still need real-machine acceptance」；`docs/platform-builds.md:87-88` 把 LAN 配对列在私有产品的机器验收中；监听为 `0.0.0.0` 随机端口（`lan/src/server.rs:102-112`）。
- 影响：公共版也有该能力（默认关闭）。开启后会触发防火墙提示；若用户拒绝，配对应表现为明确失败。当前无 Windows 实测证据。
- 建议：首发把手机共享标为「实验/可选」，或用 I-10 证明「默认不监听」；若要在 Windows 上宣传该能力，必须先完成 I-11 的实机验收。

### S4 记录即可

- **R-25** `updates/beta.json`/`beta.xml` 是 macOS 更新清单，与 Windows 无关；勿误当作 Windows 发布元数据（`updates/beta.json:2`、其 `platforms` 仅 darwin）。
- **R-26** 历史数据目录名 `app.agenthud.next` 的解码/迁移逻辑在 Windows 首装不会触发（`data_folder.rs:24,34+`）。
- **R-27** `HKCU\Software\Agent HUD\…`「Installer Language」值只在勾选删数据时清理（模板行为），属正常。

---

## 4. 对既有 P0 项的复核结论

### 4.1 P0-1：`core/src/log_files.rs` 客户端日志识别硬编码

**结论：不阻塞 Windows 首发。**

事实：`src/crates/core/src/log_files.rs:322-383` 的 `accepts_source` 用 `match source` 硬编码了各客户端的文件名与相对目录规则（`subagents`、`tool-results`、`chats`、`brain`、`rollout-`、`wire.jsonl`…），其中含大量客户端字面量；这确实是「客户端知识留在 core」的债务，且已在基线中登记：`src/tooling/client-literals.json:20` = `"src/crates/core/src/log_files.rs": 40`。

判定为不阻塞的理由：

1. **规则与操作系统无关**。它只看文件名和相对目录名，Windows 上 Claude/Codex/Cursor 等客户端写入的仍是同名文件。OS 差异已被拆走：`log_files.rs:13-19` 选择 `log_files_windows.rs`，后者只做分隔符归一（`log_files_windows.rs:3`）；数据库路径键迁移在 `src/crates/core/src/database/windows_paths.rs`。
2. **没有第二套解析或记账路径**。Windows 复用的就是这套共享实现，符合团队边界要求；在这里做「平台化改造」反而会引入双路径风险。
3. **它是既有基线，不是本次改动引入的回归**。`check:clients` 默认只报告、仅对 `agents` 内的 OS 条件失败（`src/tooling/check-clients.mjs` 头部注释）。
4. **它的失败模式是「漏采某客户端」，可在验收中被发现**：§2.G 用真实客户端逐项验证（G-3…G-9）即可覆盖；首发不因它阻塞。

残余风险与建议：新增客户端或某客户端在 Windows 上改名时，需要改 core（跨层改动）。因此建议把它列为**改造第二阶段**的独立重构（把命名规则迁回 `src/crates/agents/src/<id>/` 的描述符），**不要与 Windows 首发绑在一起**。

### 4.2 P0-2：l10n 全局语言状态

**结论：不阻塞 Windows 首发，但需要 1 个低成本补丁，并列入已知限制。**

事实：`src/crates/l10n/src/lib.rs:13-14` 是两个进程级 `AtomicBool`；`SYSTEM_CHINESE` 只在启动时由 `src/crates/host/src/lib.rs:858` 写入一次；`CHINESE` 在每次快照由 `src/crates/core/src/snapshot.rs:205` 的 `follow(&settings["language"])` 覆盖；文案在生成瞬间定稿（`l10n/src/lib.rs:4-9` 注释自述）。

判定为不阻塞的理由：

1. **单进程单用户桌面模型**。公共版以一个进程运行一套宿主、一套设置（`main.rs` 调用 `run_with_context(context, None)`，扩展为 `None`），不存在两个产品在同一进程里争用语言。
2. **一致性可保证**。UI、托盘、HUD 都读快照里的 `language`（`tray.rs:151`、`hud/src/vendors.rs:67,110`），切换语言后下一次快照即全量一致。
3. **系统语言判定本身正确**。`src/crates/host/src/shell/windows.rs:21-24` 用 `GetUserDefaultUILanguage() & 0x3ff == 0x04`，zh-CN/zh-TW/zh-HK/zh-SG 的主语言 ID 都是 `0x04`，判定成立。
4. **没有跨进程传递需求**。HUD 文本由 Core 生成后随快照下发，前端不按平台重算（`format.ts:598-607` 优先用 `snapshot.language`）。

真实缺陷（P2，不阻塞）：

- **a) 子进程语言恒英文**：`cli::entry`（MCP relay）与 `hooks::entry` 在 `host/src/lib.rs:844-848` 返回，而 `set_system_chinese` 在 `:858` 才执行 → 这两条路径上的用户可见错误串在中文系统仍为英文。修法最小：把该调用前移到两个 `entry` 之前。
- **b) 运行时切系统语言不生效**：需重启（`lib.rs:858` 只执行一次）。
- **c) 全局状态与测试**：`l10n` 的测试直接改全局（`l10n/src/lib.rs:44-61`），并行测试存在顺序耦合；不影响发布产物。

建议：首发前只做 a) 的前移（一行位置调整，不改语义），b)/c) 写进已知限制与技术债清单。

### 4.3 结论对照「改哪里、为什么改、什么不该碰」

| 该改 | 原因 | 位置 |
| --- | --- | --- |
| 加 `nsis.installerHooks`（Run 值删除 + 可选数据清理） | R-03 / R-04：唯一能覆盖模板删除范围之外残留的位置 | `src/apps/desktop/src-tauri/tauri.windows.conf.json` |
| 加 `nsis.languages` / `displayLanguageSelector` / `allowDowngrades` | R-08 / R-10：纯配置 | 同上 |
| 签名配置与 release 工作流 | R-01 / R-02：发布工程 | 同上 + `.github/workflows/` |
| 版本号单一来源 | R-02：避免 0.1.0 出包 | `tauri.conf.json:5` 与构建注入 |
| Windows 标题栏/空白带 | R-12：观感 | `tauri.conf.json`（平台覆盖）+ 前端按平台收起 44px |
| 语言设置前移 | P0-2 a) | `src/crates/host/src/lib.rs:844-858` |
| README/发布说明 Windows 段 | R-06 / R-07 | `README.md:160,196`、`docs/platform-builds.md` |
| CI 补 `test:plugins` 与安装冒烟 | R-14 | `.github/workflows/windows.yml` |

| 不该碰 | 原因 |
| --- | --- |
| 为 Windows 新增第二套 transcript 解析或 token 记账 | 违反「一套共享 core」边界；`check:platform` 也会拒绝 OS 分支进入共享代码 |
| 把 `accepts_source` 的客户端规则就地改成平台分支 | P0-1 与 Windows 无关；要改就整体迁到 `agents/`，且不与首发绑定 |
| 为「卸载清理」去改客户端配置/技能格式 | 应通过「卸载前移除」+ 文档解决，避免破坏用户客户端配置 |
| 共享层新增 `cfg!(windows)` 逻辑 | 边界规则：OS 逻辑只进 `platform/src/os/windows` |
| 私有产品的 Remote / CloudKit / 订阅范围 | 公共版不含；手机共享是公共版唯一可选网络能力，按 R-23/R-24 处理 |
| DSH 配置快照与 Swift 参考实现 | 与本次验收无关 |

---

## 5. 发布准入判定表（Gate）

**必须全绿才能发（S1）**

- [ ] 安装包、主程序、`uninstall.exe` 三者签名有效且带时间戳（R-01）
- [ ] 版本号非占位值，发布资产含 `SHA256SUMS` + release notes + `provenance.json`（R-02）
- [ ] 卸载后 `Run` 无 `app.agenthud.windows` 残留（R-03）
- [ ] 卸载后安装目录、快捷方式、卸载注册项全部清除；应用数据按勾选删除且有说明（R-04）
- [ ] 客户端配置/技能/插件的手工清理步骤已写进发布说明（R-05）
- [ ] README 与发布说明的能力描述与实现一致（R-06 / R-07）
- [ ] §2.B 全部 16 项在 2 个系统 × 2 种账户 × 中英环境下通过

**发布前应做（S2，可与发布同批）**

- [ ] 中文安装向导（R-08）
- [ ] 离线安装策略已声明或改 offlineInstaller（R-09）
- [ ] `allowDowngrades: false`（R-10）
- [ ] Windows 标题栏不重复（R-12）
- [ ] CI 补 `test:plugins` + 安装/卸载冒烟（R-14）

**写进发布说明的已知限制（S3）**

- [ ] 公共版 Windows 不含客户端 hooks（审批/提问依赖 DeepSeek Harness 插件）
- [ ] 显示变化最长 3 秒生效；独占全屏与「所有工作区可见」不保证
- [ ] 无全局快捷键，入口在托盘
- [ ] 无应用内自动更新
- [ ] 部分子进程提示恒为英文（P0-2 a），系统语言改动需重启
- [ ] 手机共享默认关闭；若在 Windows 上宣传该能力，须先完成 I-11 实机验收（R-24），并说明凭据需手工清理（R-23）

---

## 6. 验证方式（本报告如何被复核）

1. **配置类结论**：直接读 `tauri.conf.json` / `tauri.windows.conf.json` / workflows，并用 Tauri 官方 schema（`https://schema.tauri.app/config/2`）核对字段适用范围（`titleBarStyle`、`hiddenTitle`、`allowDowngrades`、`nsis.*`）。
2. **NSIS 行为结论**：与锁定工具链（`@tauri-apps/cli 2.12.3` → `tauri-bundler 2.10.3`）的 `installer.nsi` 模板比对；**最终以 §2.B 在真实安装包上的实测为准**。
3. **代码行为结论**：引用到文件与行号，可直接打开核对。
4. **本报告未执行的部分**：所有真机项（签名、安装、卸载、多屏、托盘、客户端采集）必须在 Windows 机器上按 §2 执行并留存 §2.B.1 的基线快照与卸载后快照用于对比。
