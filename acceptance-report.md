# Agent HUD 1.0.0 最终交付只读验收报告

- 验收日期：2026-12-19
- 仓库：`agent-hud-open`
- 基线：`8c87ca87fbe437e036d208a5b7d177536b60b10d`（本任务仓库 HEAD 即为 8c87ca8，工作树干净）
- 被验对象：`final/final-combined.patch`（sha256 `90afe983e8840d985a265d9bbc49c394cb4604d7ab0f06eb63b3e339c1e1bd99`，与声明一致）
- 旁证材料：`final/final-report.md`、`windows-release/windows-release.patch`、`REPORT.md`、`SHA256SUMS`、`provenance.json`
- 方式：仓库外临时 worktree（`/tmp/acc-hud-8c87ca8`）应用补丁后只读检查；未修改产品代码、补丁或安装包
- 安装包：位于打包任务沙箱 `/workspace/agent-hud-open-adjzt611/dist/windows/Agent HUD_1.0.0_x64-setup.exe`，本沙箱不可读。**报告中的安装包字节与结构结论均以 `windows-release/REPORT.md` 与 `SHA256SUMS` 的声明为准，我未独立复核其字节。**

---

## 0. 结论摘要

**结论：不通过（1 项阻断）。**

- 补丁可干净应用，文件量、增删行数、无构建产物、macOS 代码影响面均与报告一致。
- 请求复核的 3 条红线（transcript/token 单一、OS 分支、held 正文）在**字面路径**上成立；平台/包边界脚本与所要求的测试全部通过。
- 但发现 1 条新的安全阻断：**人员专用的 `message_action` 被列入 Agent 可达的本地工具通道白名单**（`message_send` 等 7 个 Agent 工具之外的第 8 个方法）。同用户的任意进程（包括具备 shell 的 Agent）可直连该通道批准/拒绝 held 消息、以“用户”身份发消息、改权限，绕过首次联系/广播/暂停审批，并在审计中写成 `user`。未修复时，Agent 可自行批准发给自己的 held 消息再经 inbox 读取正文，原红线在运行期不成立。
- 另有 5 项发布前条件、若干建议，见 §8。修复 B1 并重出补丁/安装包后，可转为“有条件通过”。

---

## 1. 补丁应用与文件核对

在仓库外创建 detached worktree（`git worktree add --detach /tmp/acc-hud-8c87ca8 8c87ca8`）后执行：

| 项 | 结果 | 依据/命令 |
| --- | --- | --- |
| `git apply --check final-combined.patch` | 通过，无冲突、无 fuzz 报错 | 退出码 0 |
| `git apply` 实际应用 | 通过 | 退出码 0 |
| 文件数 | **81**，与报告一致 | `git add -A && git diff --cached --name-only \| wc -l` |
| 增删行 | **+11273 / −316**，与报告一致 | `git diff --cached --numstat` 汇总 |
| 产物目录 | 无 `dist/`、`target/`、`.build/`；无 `GIT binary patch` | 文件清单与补丁内容扫描 |
| 冲突标记 | 补丁应用后全树无 `<<<<<<<`/`>>>>>>>`/`=======` | `grep` |
| 补丁 sha256 | `90afe983…bd99`，与任务声明一致 | `sha256sum` |

文件清单与 `final-report.md` 的 81 文件口径一致；补丁内**没有**构建产物或二进制块。

### 1.1 与 Windows 补丁的关系

- `windows-release.patch`（39 文件，sha256 `061fd111…672d`）在干净 `8c87ca8` 上 `git apply --check` 与实际应用均通过。
- 把该 39 文件逐一与最终树比较：**34 个逐字节一致**，**3 个重叠文件不同**（`src/apps/mcp/src/index.ts`、`src/crates/host/src/lib.rs`、`src/packages/app/src/App.tsx`），**2 个删除文件**（`updates/beta.json`、`updates/beta.xml`，两侧均已删除）。
- 39 + 45 − 3 = 81 与最终补丁文件数吻合，佐证“Windows 39 文件 + 集成 45 文件、3 个文件重叠”的合并叙事。3 个重叠文件均同时保留了 Windows 与消息通道改动（见 §3）。
- 局限：`85bbff3` 只存在于打包任务沙箱，本仓库无此对象；`combined.patch` 也未随材料提供，因此**无法逐字节重放**“`85bbff3` + combined.patch → 最终树”的合并过程，只能以上述文件集与内容比对作为佐证。

### 1.2 macOS 产品代码

- 未触碰 `src/crates/platform/src/os/macos/**`、`src/crates/share/**`、`src/crates/host/src/hud/macos.rs`。
- 唯一 macOS 适配文件改动为 `src/crates/host/src/system/macos.rs` 新增 12 行、两个恒空/恒零的桩函数：
  - `installed_hook_owner() -> None`
  - `forget_credentials() -> Ok(0)`
- macOS 正常运行路径不经过这两个函数（`run_with_context` 不传 `canonical_executable`，`installed_hook_owner()` 返回 `None`；`forget_credentials` 仅由 `--uninstall-integrations --all` 调用）。**运行行为不变**，但“未改 macOS 产品代码”严格说应表述为“仅新增 macOS 适配层死桩，无行为变更”。

---

## 2. 红线复核

### 2.1 无第二套 transcript 解析、无第二套 token 记账

| 检查 | 结果 | 依据 |
| --- | --- | --- |
| 消息通道是否读 transcript | 否 | `src/crates/core/src/messages/mod.rs:1-8` 明确“不读 transcript、不计价 token”；模块内无文件读取/解析 |
| 是否新增 token/usage 记账 | 否 | 消息模块只操作 SQLite 表、策略、快照、MCP 工具；无 token/usage 聚合代码 |
| transcript 改动性质 | 既有解析器的性能重构，非新路径 | `src/crates/agents/src/transcript/live.rs:226-248`（`head()` 改为逐字段构造，语义等价）；`.../log.rs:319-327`（`restore_buckets` 用 `mem::take` 避免克隆，`note_bucket` 不读 `self.turns`，等价） |

### 2.2 共享代码无按 OS 分支，OS 逻辑只在 `platform/src/os/*`

| 检查 | 结果 | 依据 |
| --- | --- | --- |
| 新增 Rust 代码中的 `cfg(target_os/windows/unix)` | **0 处** | 对补丁所有 `+` 行扫描，仅命中一条测试夹具文本 |
| 平台边界脚本 | 通过 | `node src/tooling/check-platform-boundary.mjs` → `Platform boundary: shared code selects adapters only through mod/use selectors.` |
| 包边界脚本 | 通过 | `node src/tooling/check-package-boundary.mjs` → `Package boundary: 8 packages import each other only by name.` |
| 测试路径脚本 | 通过 | `node src/tooling/check-test-paths.mjs` → `Test paths hold on every OS.` |
| OS 专属改动位置 | 合法 | 平台差异只出现在 `platform/src/os/windows/apps.rs`、`platform/src/os/windows/mod.rs`、`host/src/system/{windows,linux,macos}.rs`、`lan/src/credentials/credential_windows.rs` 等 OS 命名文件 |

**一处原则性偏差（非阻断）**：`src/packages/app/src/App.tsx:512-515` 新增前端 `navigator.userAgent` 判断（`Macintosh|Mac OS X`）来决定是否渲染 44px 拖拽带。这是共享前端包里的运行时 OS 分支；边界脚本覆盖不到 JS，但与“共享代码不按 OS 分支”的团队原则有张力。建议改用快照中已存在的 `snapshot.connection.platform`（`src/crates/core/src/snapshot.rs` 的 `connection.platform`），让平台事实只由 platform 层提供。见 §8 S1。

### 2.3 held 消息正文不可经 inbox/thread/snapshot 被 Agent 读取

在**代码路径层面**成立：

| 通道 | 保护 | 依据 |
| --- | --- | --- |
| `message_inbox` | SQL 只取 `delivered/claimed/read/replied/completed`；held 仅计数，不进入 `items` | `src/crates/core/src/messages/view.rs:30-33, 95-105` |
| `message_thread` | `THREAD_ITEM` 要求“自己发出”或“已交付且可读”；held/user 定向不在视图内 | `view.rs:155-190` |
| `snapshot.agentMessages.latest` | held 消息 `text`/`subject` 置 `null`，只留收件人元数据 | `view.rs:601-613` |
| HUD held 卡 | 只显示元数据，不显示正文；正文只在“人”的页面（`message_page`）可见 | `view.rs:274-320`、`src/packages/hud/src/messages/HeldMessagesCard.tsx` |
| `message_claim` / `message_ack` | held 状态直接拒绝 | `src/crates/core/src/messages/mod.rs:737-745, 834-839` |
| 验证测试 | `a_held_body_is_not_handed_to_its_recipient_until_approved` 通过，覆盖 inbox/thread/snapshot 与批准后放行 | `message_tests.rs:688-748`，实跑 21/21 通过 |

**但运行期可被绕过（B1）**：见 §2.4。

### 2.4 B1（阻断）：`message_action` 暴露在 Agent 可达通道

事实链：

1. 本地工具通道（Unix socket 0600 / Windows 命名管道，按当前用户 ACL）接受 JSON 请求并按 `method` 分发：`src/crates/host/src/tools.rs:110-166`。
2. 消息方法白名单显式包含人员专用的 `message_action`，并把它归入写方法：
   - `src/crates/host/src/tools.rs:248-257`（`MESSAGE_METHODS` 第 8 项）
   - `src/crates/host/src/tools.rs:260-266`（`MESSAGE_WRITES`）
3. `message_action` 在 Core 中不做调用者校验：`src/crates/core/src/lib.rs:494` → `messages::action`（`messages/mod.rs:1019`）。`approve/reject`（1023-1084）直接改状态、可写 `allow/deny` 权限，审计 actor 固定写 `user`；`send` 走 `send_as_person`，以“用户”身份发送且被视为已批准。
4. 人员 UI 实际走的是 Tauri 命令 `native_request`，**不经过**该 socket：`src/packages/app/src/lib/use-hud.ts:7-11`；`App.tsx:657` 的 `messageAction` 也走 `act` → `native_request`。因此把 `message_action` 放进 Agent 通道既无必要，也无人员身份校验。
5. 消息功能开启的前提是 `hudTools` 开启，此时通道必然监听；同用户任意进程（Agent 具备 shell 即可）都能连上并发送 `{"method":"message_action","params":{"action":"approve",...}}`。

影响：

- Agent 可自行批准发给自己的 held 消息，然后经 `message_inbox` 读到正文，**实际达成“Agent 读取 held 正文”**；
- 可拒绝/暂停他人消息、`always` 写入 allow/deny 权限；
- 可以“用户”身份发消息（`send`/`reply`），绕过首次联系、广播与暂停审批；
- 审计行会记录为 `user`，事后无法区分。

威胁模型说明：该通道是按当前用户保护的本地 IPC（Unix socket `0600`，目录 `0700`；Windows 命名管道按当前用户 ACL），**没有对端进程身份校验**（`platform/src/local_tools/unix.rs` 仅校验目录属主；未使用 `SO_PEERCRED`）。具备 shell 的 Agent 与 App 同用户，因此可直连。若团队明确把“同用户本地 IPC”排除在威胁模型外，本项可降为高优先级修复；但本次验收的白线是“Agent 不可读 held 正文”，而具备 shell 的 Agent 正是同用户进程，故按阻断处理。

建议修复（小改）：

- 从 `MESSAGE_METHODS` 与 `MESSAGE_WRITES` 删除 `"message_action"`（人员 UI 无需它）；如未来确需复用通道，必须引入 Agent 无法获得的人员凭据或独立通道；
- 增加回归测试：工具通道对 `message_action`（及 `messages`）返回拒绝；
- 顺带复核 `message_page`（`"messages"`）确实不在白名单（当前不在，正确）。

---

## 3. 关键合并点复核

| 合并点 | 结果 | 依据（最终树行号） |
| --- | --- | --- |
| `App.tsx` 同时保留 `overlayTitleBar` 与 `unreadMessages` | 通过 | `App.tsx:512-515` 声明两者；`:753-756` 未读角标；`:844-847` 仅 overlay 时渲染 `.sidebar-drag-space`；无冲突标记 |
| `host/src/lib.rs` 保留 `clientHooks` seed | 通过 | `lib.rs:985-1001`：仅在无设置文件时种子 `clientHooks:true`；`seed_initial_preferences` 以 `settings_path` 存在性短路（`core/src/settings.rs:57-60`），语义与报告一致 |
| `set_system_chinese` 前置 | 通过（有合并残留） | `lib.rs:849` 与 `:854` **连续重复两次**同一调用，均位于 `cli::entry`/`hooks::entry` 之前；功能等价、幂等，但属合并残留，见 §8 C1 |
| 消息 `wake_collector` | 通过 | `lib.rs:596-598`（`message_*` 成功后 `wake_collector(REQUEST)`）；`tools.rs:154-161`；`ToolsChannel` 持有 `wake`（`lib.rs:250-253`） |
| `capabilities.messages=migrated` 且说明一致 | 通过 | `src/packages/protocol/capabilities.json:61-68`：status `migrated`；detail 所述“七个 MCP 工具”（send/inbox/claim/ack/reply/thread/channels）与 `src/apps/mcp/src/index.ts:497-640` 实际注册数量一致；默认关闭、首次联系/广播/暂停需审批、不解析 transcript、不新增 token 记账均与实现相符 |

---

## 4. 实跑验证

环境：Linux 沙箱，Node v22.23.4、pnpm 11.22.0、Rust 1.90.0。仓库要求 Node 24+，本沙箱为 22，测试仍全绿；这属于环境差异，不据此判定产品问题。

| # | 命令 | 结果 |
| --- | --- | --- |
| 1 | `git apply --check` + `git apply final-combined.patch`（8c87ca8 worktree） | **通过** |
| 2 | `node src/tooling/check-platform-boundary.mjs` | **通过** |
| 3 | `node src/tooling/check-package-boundary.mjs` | **通过** |
| 4 | `node src/tooling/check-test-paths.mjs` | **通过** |
| 5 | `node src/tooling/check-clients.mjs` | **通过**（信息项：823 vs 基线 772） |
| 6 | `cargo fmt --all --check` | **通过** |
| 7 | `pnpm install --frozen-lockfile` | **通过**（在线，6s；锁文件未变） |
| 8 | `pnpm typecheck` | **通过**（8 个 workspace 包） |
| 9 | `pnpm test:ts` | **通过：119 tests / 0 fail**（2819ms） |
| 10 | `pnpm test:mcp` | **通过：9 tests / 0 fail** |
| 11 | `pnpm build` | **通过**（Vite 548ms + MCP `tsc`） |
| 12 | `pnpm exec prettier --check "src/**/*.{ts,tsx,mjs,css}"` | **通过** |
| 13 | `cargo test -p agent-hud-core message_tests` | **通过：21 passed / 0 failed（138 filtered）** |
| 14 | `cargo clippy -p agent-hud-core --tests` | **通过，无警告** |

未运行及原因（**未标记为通过**）：

| 命令 | 原因 |
| --- | --- |
| `cargo clippy --workspace --tests --target x86_64-pc-windows-msvc` | 本沙箱无 cargo-xwin/MSVC 头库与 clang-cl，无法复现交叉 clippy |
| `cargo check -p agent-hud-host --tests` | 缺 GTK/WebKit/gtk-layer-shell 开发库；未安装（体量大且与验收结论无关） |
| `cargo test --workspace` | 同上，host/desktop 依赖系统 GUI 库 |
| `bash src/tooling/build-windows-cross.sh` | 无交叉工具链，无法重建 NSIS |
| 安装包字节/结构 | 安装包在另一任务沙箱，跨沙箱不可读；仅核对声明 |
| macOS/Windows 运行时 | 无对应真机 |

沙箱补充说明：为运行 Rust 测试，我在**验收沙箱**内安装了 `gcc`/`libc6-dev`（原缺 `cc` 链接器），并在临时 worktree 安装 pnpm 依赖；未改动任何产品文件、补丁或安装包。

---

## 5. Windows 发布审计 7 条阻断项逐条判定

| # | 阻断项 | 判定 | 依据 |
| --- | --- | --- | --- |
| 1 | 卸载清 Run 值与凭据/集成 | **闭环（代码层）** | `installer-hooks.nsh:83-90` 删除 `${PRODUCTNAME}`、`app.agenthud.windows`、`app.agenthud.next` 三个 Run 值；`:48-77` 先跑 `--uninstall-integrations`（钩子必删，插件/MCP/技能/凭据由 `--all` 控制，交互默认“是”、静默必删）；`cli/uninstall.rs` 调 `hooks::remove_client_hooks`、插件卸载与 `system::forget_credentials`；`credential_windows.rs:90-128` 按 `Agent HUD/*` 前缀枚举删除。真机待验 |
| 2 | 数据清理默认 | **闭环** | `installer.nsi:482-485` 卸载确认页复选框默认勾选；模板 `:920-936` 删除 `%APPDATA%/${BUNDLEID}` 与 `%LOCALAPPDATA%/${BUNDLEID}`；未勾选时 `installer-hooks.nsh:102-116` 再问一次（默认“是”），静默直接删；并覆盖旧标识 `app.agenthud.next` |
| 3 | 版本与发布身份/allowDowngrades/tag 工作流 | **闭环** | 版本统一 1.0.0：`Cargo.toml:6`、`tauri.conf.json`、`tauri.windows.conf.json`、根/desktop/mcp/app 的 `package.json`、`mcp/src/index.ts:291`；`updates/beta.json|xml` 删除；`tauri.windows.conf.json` 的 `allowDowngrades:false`；`.github/workflows/windows-release.yml:49-59` 校验 tag=`v<version>` 且拒绝 alpha/beta/rc/preview/test；`:98-118` 发布安装包+SHA256SUMS+provenance。工作流本身未在 Windows runner 实跑 |
| 4 | Components 集成选项与 HookOwner | **闭环** | `installer.nsi:416` Components 页；`:506-507` 中英 `LangString AgentIntegrations`；`:823` 为第 3 个 Section（索引 2），默认选中；`installer-hooks.nsh:17-23, 35-46` 选中则写 `HKCU\Software\AgentHUD\HookOwner=$INSTDIR\Agent HUD.exe`，取消则删值删空键；应用侧 `system/windows.rs:108-118` 校验“注册路径==当前可执行文件”，`host/src/lib.rs:982-1006` 仅此情况种子 `clientHooks` |
| 5 | 中英文与原生标题栏 | **闭环** | `tauri.windows.conf.json`：`languages:["English","SimpChinese"]`、`displayLanguageSelector:false`、`titleBarStyle:"Visible"`；`App.tsx:512-515, 844-847` 非 macOS 不渲染 44px 拖拽带。前端用 UA 判断属偏差，见 §8 S1 |
| 6 | `set_system_chinese` 前置 | **闭环（有残留）** | `host/src/lib.rs:849/854` 均在 `cli::entry`（856）与 `hooks::entry`（859）之前；但确为两次重复调用，应清理一项 |
| 7 | 3 秒轮询说明 | **闭环（已知限制）** | `host/src/screens/windows.rs:6` `POLL=3s`；`hud/plans.rs:234-259` `measure` 先比较签名，相同直接 `Ok(None)`，不重绘/不移动；调用方 `coordinator.rs:276-288` 仅在 `Some` 时发布；`docs/windows-release.md:160-163` 已记录 |

---

## 6. 安装包与 windows-release 材料核对

| 项 | 声明 | 核对结果 |
| --- | --- | --- |
| 安装包名 | `Agent HUD_1.0.0_x64-setup.exe` | 与 `REPORT.md`、`provenance.json` 一致 |
| 大小 | 42,922,450 字节（40.93 MiB） | 仅声明；算术一致（42,922,450/1,048,576=40.93） |
| SHA-256 | `50974c861f66c21cffdf24c4ae8a7113dac6b9546978792dd11889ad778ee2d2` | `REPORT.md`、`SHA256SUMS` 两处一致；**未独立复核字节** |
| provenance | 版本 1.0.0、revision `85bbff3…`、`signed:false`、workingTree:true | 字段自洽；但 revision 指向**基线提交**，未记录合并后树/`final-combined.patch` 的哈希，安装包与最终补丁无法密码学绑定（见 §8 C4） |
| 安装器内容 | 三个 exe 大小、x64 机器类型、`Agent HUD.exe` 仅 3 字节 Tauri 打包标记差异 | **仅声明，无法复核** |
| NSIS 结构 | Components 页、双语 LangString、DisplayVersion、版本资源 | 与补丁中的模板/钩子一致；生成物未复核 |
| 未签名 | `signed:false` | 与声明一致 |

结论：材料内部一致，但“安装包 ↔ 最终源码”的绑定强度不足；建议发布前提交合并结果并让 provenance 指向该提交，或从 `final-combined.patch` 重建并记录补丁 sha。

---

## 7. 其他发现（非阻断）

- **S1 前端 UA 分支**：`App.tsx:512-515` 用 `navigator.userAgent` 判断 macOS；建议改用 `snapshot.connection.platform`，避免共享前端按 OS 分支。
- **S2 快照对 Agent 暴露已交付消息正文**：`hud_snapshot` 返回完整快照，`agentMessages.latest` 含最近 5 条**已交付**消息的 200 字符正文（`view.rs:566-618`），不按调用者会话过滤。held 已正确置空；但任意 Agent 可读到其他 Agent 之间已交付消息的片段。若这不是预期设计，建议对 Agent 侧快照裁剪 `agentMessages.latest` 或按调用者过滤。
- **S3 本地通道的调用者自述**：`Participant::caller` 只校验 `caller.client` 是合法名称（`messages/mod.rs:75-112`），不校验其是否确为该 Agent 的会话；同用户进程可冒充任意 Agent 领取已交付消息。属既有本地 IPC 威胁模型，建议在后续阶段引入会话凭据。
- **S4 NSIS Section 索引硬编码**：`installer-hooks.nsh:20-23` 依赖“集成选项是第 3 个 Section（索引 2）”；模板升级若增删 Section 会静默错位。已有注释提醒，建议在构建脚本加断言。
- **S5 报告文字不准确**：`final-report.md:45-46` 称“补丁未改 Cargo.toml/锁文件”，但最终补丁实际把 `Cargo.toml:6` 与 `Cargo.lock` 的版本从 0.1.0 改为 1.0.0（来自 Windows 补丁）。不影响代码，但影响审计可追溯性。

---

## 8. 结论与条件

### 8.1 阻断项（必须修复后才能通过）

- **B1**：`src/crates/host/src/tools.rs:248-266` 把人员专用的 `message_action` 放进 Agent 可达白名单；`messages::action`（`messages/mod.rs:1019`）无调用者校验。效果：Agent 可自行批准 held 消息后读取正文、以“用户”身份发消息、改权限，审计记为 `user`。**修复建议**：从 `MESSAGE_METHODS` 与 `MESSAGE_WRITES` 删除 `"message_action"`（人员 UI 走 `native_request`，无需该通道），并加“工具通道拒绝 message_action/messages”的回归测试。

### 8.2 条件（B1 修复后仍需完成）

- **C1**：清理 `src/crates/host/src/lib.rs:849/854` 重复的 `set_system_chinese` 调用（合并残留），重出 `final-combined.patch`。
- **C2**：修正 `docs/windows-release.md:84,143` 的注册表键名：代码实际是 `HKCU\Software\AgentHUD`（`installer-hooks.nsh:18`、`system/windows.rs:146`），文档写成 `HKCU\Software\Agent HUD`，会误导真机验收。
- **C3**：修正 `final-report.md:45-46` 关于“补丁未改 Cargo.toml/锁文件”的事实错误，并如实记录“合并结果未提交、安装包由工作树构建”。
- **C4**：建立安装包与源码的可验证绑定：提交合并结果并让 `provenance.json` 指向该提交；或从最终补丁重建安装包并在 provenance 中记录补丁 sha 与构建脚本版本。当前 revision 只是基线 `85bbff3`，无法证明安装包等于本补丁产物。
- **C5**：在真实 Windows 10/11 x64 上执行 §9 清单并留档（安装/卸载/静默/升级/降级/HookOwner/WebView2/hooks/消息页与 HUD held 卡）。

### 8.3 判定

- 代码质量与测试面：良好。补丁自洽、边界脚本全绿、119 TS + 9 MCP + 21 Rust 测试通过、格式与 core clippy 干净。
- 发布安全面：**不通过**，唯一原因是 B1。B1 修复是一处数组删项加回归测试，修复后可转为“有条件通过”，条件为 C1–C5。

---

## 9. 发布前仍需 Windows 真机执行的清单

1. 双击安装，逐页检查 Welcome → License → 路径 → Components（“Agent integrations (hooks)”默认勾选）→ 开始菜单 → 进度 → 完成；中英文跟随系统语言，无 beta/preview/test 字样。
2. 设置 → 应用出现 Agent HUD 1.0.0（图标、版本、卸载入口）。
3. 首次启动：原生标题栏，侧栏顶部无 44px 空白带；语言/主题正常。
4. 保留集成安装：Settings → Agent plugins 显示 hooks；Claude Code 审批/提问进入 HUD；消息页发送/领取/回复；未读角标与 HUD held 卡一致；**关闭“Let agents message each other”后 7 个消息工具均不可用**。
5. 取消集成重装：`HKCU\Software\AgentHUD` 不存在，客户端配置未改。
6. 开机自启写入/删除 `HKCU\...\Run\app.agenthud.windows`。
7. 交互卸载与 `uninstall.exe /S`：目录、快捷方式、应用列表项、Run 值、产品注册表键全清；数据默认删除；客户端 hooks 被摘除；`Agent HUD/*` 凭据被清除（选“是”/静默）。
8. 静默安装 `/S`、`/NS`、`/D=`、`/R`；升级保留数据与集成；降级被拒绝。
9. 含空格/非 ASCII 路径、双屏不同缩放、断连显示器、托盘菜单、`--mcp` 中继。
10. **B1 回归**：在消息功能开启时，用同用户脚本直连本地工具通道发送 `message_action`，应被拒绝；Agent 工具列表中也不应出现任何批准入口。

---

## 10. 未复核项与声明

- 未读取、未修改、未独立复核安装包字节；安装包大小/哈希/内部结构均以 `windows-release/REPORT.md` 与 `SHA256SUMS` 声明为准。
- `combined.patch`、`85bbff3` 提交、打包沙箱工作区均不可得，合并过程只能间接佐证（39+45−3=81、34/39 逐字节一致、3 个重叠文件同时含双方意图）。
- 未在 macOS/Windows 真机运行；`cargo clippy`（Windows target）、`cargo check -p agent-hud-host`、`build-windows-cross.sh` 未运行，原因见 §4。
- 本报告为只读验收，未修改产品代码、补丁或安装包。

---

## 附录 A：关键命令与输出摘录

```
$ git -C /workspace/agent-hud-open-7cocvsak rev-parse --short HEAD
8c87ca8
$ sha256sum final-combined.patch
90afe983e8840d985a265d9bbc49c394cb4604d7ab0f06eb63b3e339c1e1bd99
$ git apply --check final-combined.patch && git apply final-combined.patch
（无输出，退出码 0）
$ git add -A && git diff --cached --stat | tail -1
81 files changed, 11273 insertions(+), 316 deletions(-)
$ node src/tooling/check-platform-boundary.mjs
Platform boundary: shared code selects adapters only through mod/use selectors.
$ node src/tooling/check-package-boundary.mjs
Package boundary: 8 packages import each other only by name.
$ node src/tooling/check-test-paths.mjs
Test paths hold on every OS.
$ cargo fmt --all --check
（退出码 0）
$ pnpm typecheck
（8 个包全部 Done，退出码 0）
$ pnpm test:ts
# tests 119 / # pass 119 / # fail 0
$ pnpm test:mcp
# tests 9 / # pass 9 / # fail 0
$ cargo test -p agent-hud-core message_tests
test result: ok. 21 passed; 0 failed; 0 ignored; 138 filtered out
$ cargo clippy -p agent-hud-core --tests
Finished `dev` profile ... （无警告）
```
