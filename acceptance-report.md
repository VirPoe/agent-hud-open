# Agent HUD 1.0.0 最终交付只读验收报告（复检 v2）

- 验收日期：2026-12-19（复检）
- 仓库：`agent-hud-open`
- 基线：`8c87ca87fbe437e036d208a5b7d177536b60b10d`
- 被验对象：`final/final-combined.patch`，sha256 `4a1578910842d68bfb6acb9e9d4c81f32c38434c4ef2183e9ffcddd5e4b153a8`（与声明一致）
- 报告：`final/final-report.md`，sha256 `fe36d0c91efb34f6828d524728fceac90791cbbf5aaee6857f440e100062d3bf`（与声明一致）
- 材料：`final/SHA256SUMS`、`windows-release/{REPORT.md,SHA256SUMS,provenance.json}`
- 方式：仓库外临时 worktree（`/tmp/acc2`，从 `8c87ca8` 检出）应用补丁后只读检查；未修改产品代码、补丁或安装包
- 安装包：`/workspace/agent-hud-open-adjzt611/dist/windows/Agent HUD_1.0.0_x64-setup.exe`，42,917,938 字节，sha256 `6c92002b7fab50a42944fbd826e3d0169cc13e9fd5756614c27af106d23f3e9b`。该文件在打包任务沙箱，本沙箱不可读，**未独立复核其字节**；报告以 `final/SHA256SUMS` 与 `provenance.json` 的声明与绑定为审查对象。
- 说明：验收期间主工作区 HEAD 为 `59c5af0`（`feat: update workspace`，在 8c87ca8 之上），本报告仍以任务指定的 `8c87ca8` 为基线，在独立 worktree 中复现，不依赖主工作区改动。

---

## 0. 结论

**结论：有条件通过。**

- 上轮唯一阻断 B1（`message_action` 经 Agent 可达通道绕过审批）**已闭环**。
- 上轮条件 C1–C4 **已全部落实且可复核**；C5（Windows 真机）仍为发布前唯一硬性残余条件。
- 补丁可干净应用，文件量/增删行数/哈希与材料一致；transcript/token 单一、OS 边界、held 正文保护三条红线在修复后同时成立。
- 本轮实跑：`message_tests` 21/21、B1 回归 1/1、TS 119/119、MCP 9/9、typecheck、build、prettier、三个边界脚本、`cargo fmt --check`、host clippy（Linux）全部通过。

**残余条件：C5 —— 在真实 Windows 10/11 x64 上执行 §8 的 10 项清单并留档。** 另有 4 条非阻断建议（§7）。

---

## 1. 哈希与材料自洽性

| 对象 | 声明 | 实测/核对 |
| --- | --- | --- |
| `final-combined.patch` | `4a157891…153a8` | **一致** |
| `final-report.md` | `fe36d0c9…d3bf` | **一致** |
| `final/SHA256SUMS` | 列出补丁、报告、安装包三行 | 三行哈希与补丁/报告实测一致，安装包行与 `windows-release/SHA256SUMS`、`provenance.installerSha256` 完全相同 |
| 安装包 | 42,917,938 字节；`6c92002b…f3e9b` | 大小/哈希三处声明一致（`final-report`、`final/SHA256SUMS`、`windows-release/{REPORT,SHA256SUMS,provenance}`）；**字节未复核** |
| provenance | `source.patch=final-combined.patch`、`source.sha256`、`source.files=81`、`source.workingTree=true`、`source.mergedCommit=ef8cd31…`、`installerBytes=42917938`、`installerSha256`、`signed=false` | 字段齐全、类型正确、与补丁和安装包声明一致 |
| 基线 | `8c87ca8…` | 与本任务仓库祖先一致 |

绑定关系：`provenance.source.sha256` = 我实测的补丁 SHA；`provenance.installerSha256` = `final/SHA256SUMS` 与 `windows-release/SHA256SUMS` 的安装包行。补丁、报告、安装包三者的哈希口径一致，C4 在“声明层面”闭合。

审计限制（非阻断）：

- `source.mergedCommit=ef8cd310098c3e3e698eb4511f73b2afe736abaf` 与旧的 `85bbff3` 在本仓库均不存在，无法核对提交对象；只能核对“补丁内容 ↔ 哈希声明”。
- 安装包字节不可读，无法做“解包哈希 = provenance”的独立验证；也无法证明安装包确由该工作树构建，只能确认材料内部自洽。`final/SHA256SUMS` 引用的安装包不在 `final/` 目录，`sha256sum -c` 需先把安装包放到同目录。

---

## 2. 补丁应用与范围

| 项 | 结果 |
| --- | --- |
| `git apply --check`（干净 `8c87ca8`） | **通过** |
| 实际应用 | **通过**，无冲突、无冲突标记 |
| 文件数 | **81** |
| 增删行 | **+11287 / −316**（与新材料一致；比上轮 +11273 多 14 行） |
| `dist/`、`target/`、`.build/` | **无**；无二进制补丁块 |
| 文件清单 | 与上轮 81 文件集合相同（仅排序差异），无新增/删除文件 |
| macOS 产品代码 | 未触碰 `platform/src/os/macos/**`、`share/**`、`hud/macos.rs`；`host/src/system/macos.rs` 仍仅为两个恒空/恒零桩（`installed_hook_owner`、`forget_credentials`），运行路径不经过 |
| Windows 补丁 | `windows-release.patch` 仍为 39 文件，SHA-256 `061fd111…672d`，可干净应用 |

本轮净增 14 行与修复内容吻合：删除 1 行重复语言调用、2 个数组项，新增回归测试与注释。

---

## 3. 阻断项 B1 复检（已闭环）

| 检查 | 结果 | 依据 |
| --- | --- | --- |
| `MESSAGE_METHODS` 不再含 `message_action` | **通过**，7 项：send/inbox/claim/ack/reply/thread/channels | `src/crates/host/src/tools.rs:247-258` |
| `MESSAGE_WRITES` 不再含 `message_action` | **通过**，4 项：send/claim/ack/reply | `tools.rs:260-266` |
| 未知方法不会落到 Core | **通过**：通道只分发消息 7 方法、`host_tools`/`host_tool` 与 HUD 工具；其余返回 `Unknown local application tool` | `tools.rs:122-245`，`_ => Err(...)` |
| 人员动作仍可用 | **通过**：前端 `act` → `native_request`；Core 仍处理 `message_action`/`messages` | `packages/app/src/lib/use-hud.ts:7-11`、`core/src/lib.rs:494-495`、`App.tsx:657` |
| 回归测试存在且有效 | **通过**：断言 `message_action`/`messages` 不在两个数组、方法数 7/4、写方法 ⊆ 读方法 | `tools.rs:443-457` |
| 回归测试实跑 | **通过：1 passed / 0 failed（25 filtered）** | `cargo test -p agent-hud-host the_local_channel_offers` |
| MCP 七个工具未受影响 | **通过**：`hud_message_send/inbox/claim/ack/reply/thread/channels` 恰好 7 个 | `src/apps/mcp/src/index.ts:521-626` |
| MCP 测试 | **通过：9 / 0 fail** | `pnpm test:mcp` |
| held 保护未被破坏 | **通过**：inbox 排除 held、thread 需 delivered+、snapshot held 正文置 null、claim/ack 拒绝 held；`message_tests` 21/21 | `messages/view.rs`、`messages/mod.rs`、`message_tests.rs:688-748` |

结论：具备 shell 的同用户 Agent 已无法通过本地工具通道调用 `message_action`，审批绕过路径关闭；B1 不再成立。

---

## 4. 条件 C1–C4 复检

| 条件 | 结果 | 依据 |
| --- | --- | --- |
| **C1** 重复语言初始化 | **已修复**：`set_system_chinese` 全文件仅 1 处，位于 `cli::entry` 与 `hooks::entry` 之前 | `host/src/lib.rs:849`，entry 在 850/853 |
| **C2** 文档注册表键名 | **已修复**：应用键 `HKCU\Software\AgentHUD`（HookOwner）；安装器键单独写作 `HKCU\Software\Agent HUD\Agent HUD`（安装位置/语言） | `docs/windows-release.md:84-85,144`；代码 `installer-hooks.nsh:18`；模板 `installer.nsi:80-81`（`Software\${MANUFACTURER}\${PRODUCTNAME}`，二者均为 `Agent HUD`） |
| **C3** 报告 Cargo 表述 | **已修正**：明确 combined.patch 未改 Cargo；Windows 补丁将版本 0.1.0→1.0.0 并新增 host 的 Windows-only `agent-hud-lan` 依赖 | `final-report.md:58-63`；实测 `windows-release.patch` 含 `Cargo.toml`、`Cargo.lock`、`src/crates/host/Cargo.toml`，后者在 `[target.'cfg(target_os = "windows")'.dependencies]` 下新增 `agent-hud-lan.workspace = true` |
| **C4** 安装包 ↔ 源码绑定 | **已落实（声明层）**：provenance 记录补丁名/哈希/文件数/工作树/合并快照/安装包字节与哈希；`final/SHA256SUMS` 同时绑定补丁、报告、安装包 | `provenance.json`、`final/SHA256SUMS`；审计限制见 §1 |

补充：Windows-only 依赖写在 Cargo target 段，不是共享代码的 `cfg(target_os)` 分支；`check-platform-boundary` 仍通过。

---

## 5. 红线与合并点复检（与上轮一致）

| 项 | 结果 | 依据 |
| --- | --- | --- |
| 无第二套 transcript 解析 | 通过 | 消息模块不读 transcript；`transcript/live.rs`、`log.rs` 仅为既有解析器性能重构 |
| 无第二套 token 记账 | 通过 | 消息模块无 token/usage 聚合；新增行无计价函数 |
| 共享 Rust 无新增 OS 分支 | 通过 | 新增 `+` 行仅 1 处 `cfg(target_os)` 命中，且是测试夹具文本；`check:platform`/`check:packages`/`check:test-paths` 全绿 |
| held 正文不可经 inbox/thread/snapshot 读取 | 通过（且 B1 绕过已关闭） | 见 §3 与 `view.rs:43-50,155-190,601-613` |
| `App.tsx`：`overlayTitleBar` + `unreadMessages` | 通过 | `App.tsx:512-515,753-756,844-847` |
| `host/lib.rs`：clientHooks seed + 语言前置 + 消息 wake | 通过 | `lib.rs:849`、`:985-1001`、`:596-598` |
| `capabilities.messages=migrated` 且说明一致 | 通过 | `capabilities.json:61-68`；“七个 MCP 工具”与 `mcp/src/index.ts` 一致 |

---

## 6. 实跑验证

环境：Linux 沙箱，Node v22.23.4（仓库要求 24+）、pnpm 11.22.0、Rust 1.90.0。为运行 host 测试，在**验收沙箱**安装了 gcc/libc6-dev、pkg-config、GTK3/WebKitGTK 4.1/ayatana/gtk-layer-shell 开发库；仅环境准备，未改产品文件。

| # | 命令 | 结果 |
| --- | --- | --- |
| 1 | `git apply --check` + `git apply final-combined.patch`（8c87ca8） | **通过** |
| 2 | `git diff --cached --stat` | **81 files, +11287 / −316** |
| 3 | `pnpm install --frozen-lockfile` | **通过**（锁文件未变） |
| 4 | `pnpm typecheck` | **通过**（8 包） |
| 5 | `pnpm test:ts` | **通过：119 / 0 fail** |
| 6 | `pnpm test:mcp` | **通过：9 / 0 fail** |
| 7 | `pnpm build` | **通过**（Vite 518ms + MCP tsc） |
| 8 | `pnpm exec prettier --check "src/**/*.{ts,tsx,mjs,css}"` | **通过** |
| 9 | `node tooling/check-platform-boundary.mjs` | **通过** |
| 10 | `node tooling/check-package-boundary.mjs` | **通过** |
| 11 | `node tooling/check-test-paths.mjs` | **通过** |
| 12 | `cargo fmt --all --check` | **通过** |
| 13 | `cargo test -p agent-hud-core message_tests` | **通过：21 / 0 fail** |
| 14 | `cargo test -p agent-hud-host the_local_channel_offers` | **通过：1 / 0 fail（25 filtered）**；host crate 同时在 Linux 完整编译通过 |
| 15 | `cargo clippy -p agent-hud-host --tests` | **通过，无警告** |

未运行及原因（**不计为通过**）：

| 命令/项 | 原因 |
| --- | --- |
| `cargo clippy --workspace --tests --target x86_64-pc-windows-msvc` | 本沙箱无 cargo-xwin/MSVC 头库与 clang-cl |
| `bash src/tooling/build-windows-cross.sh` / NSIS 重建 | 无交叉工具链；安装包由打包任务构建 |
| 安装包字节与解包结构 | 安装包在另一沙箱，跨沙箱不可读 |
| Windows/macOS 运行时 | 无对应真机 |

结论：交付方报告中的 119 TS、9 MCP、21 Rust、1 B1 回归、typecheck、build、prettier、fmt、三个边界脚本均被本轮独立复现；Windows-target clippy 与交叉出包未独立复现。

---

## 7. Windows 7 条阻断项（沿用上轮判定，本轮代码未触及）

| # | 项 | 判定 |
| --- | --- | --- |
| 1 | 卸载清 Run 值/凭据/集成 | 闭环（代码层）：`installer-hooks.nsh` 删 3 个 Run 值、HookOwner、产品键；`--uninstall-integrations [--all]` 摘 hooks/插件/MCP/技能，前缀删 `Agent HUD/*` 凭据 |
| 2 | 数据清理默认 | 闭环：卸载确认页复选框默认勾选；未勾选再问（默认“是”）；静默直接删；覆盖 `app.agenthud.next` |
| 3 | 版本/发布身份/allowDowngrades/tag 工作流 | 闭环：全仓 1.0.0；beta 清单删除；`allowDowngrades:false`；tag=`v<version>` 且拒绝预发布后缀 |
| 4 | Components 集成选项与 HookOwner | 闭环：索引 2 的 Section 默认选中；写 `HKCU\Software\AgentHUD\HookOwner`；首启仅无设置文件时种子 `clientHooks`；卸载先摘 hooks 再删 owner |
| 5 | 中英文与原生标题栏 | 闭环：English+SimpChinese；`titleBarStyle:"Visible"`；非 macOS 不渲染 44px 拖拽带 |
| 6 | `set_system_chinese` 前置 | 闭环：仅 1 处且在 `cli::entry`/`hooks::entry` 之前（本轮修复） |
| 7 | 3 秒轮询说明 | 闭环（已知限制）：`POLL=3s`，`measure` 签名相同即返回，无重绘/移动；文档已记录 |

---

## 8. 残余条件：Windows 真机清单（发布前必须执行）

1. 双击安装，逐页检查 Welcome → License → 路径 → Components（“Agent integrations (hooks)”默认勾选）→ 开始菜单 → 进度 → 完成；中英文跟随系统语言，无 beta/preview/test 字样。
2. 设置 → 应用出现 Agent HUD 1.0.0（图标、版本、卸载入口）。
3. 首次启动：原生标题栏，侧栏顶部无 44px 空白带；语言/主题正常。
4. 保留集成安装：Settings → Agent plugins 显示 hooks；Claude Code 审批/提问进入 HUD；消息页发送/领取/回复；未读角标与 HUD held 卡一致；关闭“Let agents message each other”后 7 个消息工具均不可用。
5. 取消集成重装：`HKCU\Software\AgentHUD` 不存在，客户端配置未改。
6. 开机自启写入/删除 `HKCU\...\Run\app.agenthud.windows`。
7. 交互卸载与 `uninstall.exe /S`：目录、快捷方式、应用列表项、Run 值、产品键、数据、hooks、`Agent HUD/*` 凭据全部清除（凭据需选择“是”或静默）。
8. 静默安装 `/S`、`/NS`、`/D=`、`/R`；升级保留数据与集成；降级被拒绝。
9. 含空格/非 ASCII 路径、双屏不同缩放、断连显示器、托盘菜单、`--mcp` 中继。
10. **B1 回归实测**：消息功能开启时，用同用户脚本直连本地工具通道发送 `message_action`，应返回“Unknown local application tool”；Agent 工具列表中不应出现任何审批入口；held 消息只能由人员在 Messages 页批准。

---

## 9. 非阻断建议（不阻碍本次发布）

- **S1**：`App.tsx:512-515` 用 `navigator.userAgent` 判断 macOS；建议改用 `snapshot.connection.platform`，避免共享前端按 OS 分支。
- **S2**：`hud_snapshot` 返回的 `agentMessages.latest` 含最近 5 条**已交付**消息的 200 字符正文，不按调用者过滤；held 已置空，但任意 Agent 仍可读到其他 Agent 已交付消息的片段。建议对 Agent 侧快照裁剪或按调用者过滤。
- **S3**：`Participant::caller` 只校验 `caller.client` 是合法名称，不校验是否为该 Agent 的真实会话；同用户进程可冒充任意 Agent 领取已交付消息。属既有本地 IPC 威胁模型，建议后续引入会话凭据。
- **S4**：NSIS 集成 Section 索引 2 为静态约定；模板升级需同步，建议构建期断言。
- **S5（材料）**：`final/SHA256SUMS` 引用的安装包不在 `final/` 目录，`sha256sum -c` 需先复制安装包；`mergedCommit` 对象不在本仓库，提交级复现需打包沙箱。

---

## 10. 声明

- 本报告为只读复检；未修改产品代码、补丁或安装包。
- 安装包字节、Windows/macOS 运行时、Windows-target clippy 与交叉出包未独立复核，已在 §1/§6 明确标注。
- 验收在临时 worktree 完成，结束后已移除；主工作区仓库保持在有效本地分支。

---

## 附录 A：关键输出摘录

```
$ sha256sum final-combined.patch final-report.md
4a1578910842d68bfb6acb9e9d4c81f32c38434c4ef2183e9ffcddd5e4b153a8  final-combined.patch
fe36d0c91efb34f6828d524728fceac90791cbbf5aaee6857f440e100062d3bf  final-report.md
$ git apply --check final-combined.patch && git apply final-combined.patch
（退出码 0）
$ git add -A && git diff --cached --stat | tail -1
81 files changed, 11287 insertions(+), 316 deletions(-)
$ grep -A 12 'const MESSAGE_METHODS' src/crates/host/src/tools.rs
const MESSAGE_METHODS: [&str; 7] = [ ... 不含 message_action ];
const MESSAGE_WRITES: [&str; 4] = [ ... 不含 message_action ];
$ cargo test -p agent-hud-host the_local_channel_offers
test tools::tests::the_local_channel_offers_the_agents_seven_message_tools_and_no_person_actions ... ok
test result: ok. 1 passed; 0 failed; 25 filtered out
$ cargo test -p agent-hud-core message_tests
test result: ok. 21 passed; 0 failed; 138 filtered out
$ pnpm test:ts   → # pass 119 / # fail 0
$ pnpm test:mcp  → # pass 9 / # fail 0
$ pnpm typecheck / build / prettier → 通过
$ check-platform / check-packages / check-test-paths → 通过
$ cargo fmt --all --check → 通过
$ cargo clippy -p agent-hud-host --tests → Finished，无警告
```
