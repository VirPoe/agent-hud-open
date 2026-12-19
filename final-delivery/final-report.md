# Agent HUD 最终集成与 Windows 出包报告（验收修复后重出）

日期：2026-12-19　仓库：`agent-hud-open`　基线：`8c87ca87fbe437e036d208a5b7d177536b60b10d`
分支：`windows-1.0.0`（合并快照提交 `ef8cd31`；本轮 3 个修复文件已暂存）

## 1. 结论

- 验收报告中的 1 项阻断（B1）与发布前条件（C1–C4）已全部处理；C5 为 Windows 真机项，见 §7。
- 全量验证重跑通过：119 TS、9 MCP、21 Rust message 测试、B1 回归 1 项、Windows target clippy 零
  Rust lint 警告、`cargo fmt`/prettier/三个边界脚本全绿。
- 已用 `build-windows-cross.sh` 重建 1.0.0 NSIS 安装包并更新 `SHA256SUMS`、`provenance.json`；
  provenance 现记录最终补丁名与 SHA-256，安装包、补丁、报告哈希口径一致。

## 2. 产物与哈希

| 项 | 值 |
| --- | --- |
| 安装包 | `/workspace/agent-hud-open-adjzt611/dist/windows/Agent HUD_1.0.0_x64-setup.exe` |
| 安装包大小 | 42,917,938 字节（40.93 MiB） |
| 安装包 SHA-256 | `6c92002b7fab50a42944fbd826e3d0169cc13e9fd5756614c27af106d23f3e9b` |
| 最终补丁 | `final/final-combined.patch`，81 文件，+11287 / −316 |
| 补丁 SHA-256 | `4a1578910842d68bfb6acb9e9d4c81f32c38434c4ef2183e9ffcddd5e4b153a8` |
| Windows 打包补丁 | `windows-release/windows-release.patch`，39 文件，SHA-256 `061fd111c41f0ba154301a3da107a84e5c5679a61f12bbb4981e0454a490672d` |
| provenance | `dist/windows/provenance.json`：`source.patch/sha256/files/workingTree`、`installerSha256`、`installerBytes`、`signed:false` |
| 校验和 | `dist/windows/SHA256SUMS`（与安装包一致） |

绑定关系：`provenance.json.source.sha256` = 最终补丁 SHA；`installerSha256` = 安装包 SHA；
本报告与 `dist/windows/REPORT.md` 引用同一组值；`final/SHA256SUMS` 同时列出补丁、报告与安装包哈希。
合并结果由环境快照提交 `ef8cd310098c3e3e698eb4511f73b2afe736abaf` 保存（45 文件），本轮 3 个修复
文件在其上暂存未提交；`source.workingTree: true` 与 `source.mergedCommit` 如实记录该状态。

## 3. 本轮修复

### B1（阻断）：人员专用 `message_action` 从 Agent 工具通道移除

- `src/crates/host/src/tools.rs`：
  - `MESSAGE_METHODS`：8 → 7，删除 `"message_action"`；
  - `MESSAGE_WRITES`：5 → 4，删除 `"message_action"`；
  - 注释明确：人员动作（`message_action`、`messages`）只走 `native_request`。
- 新增回归测试 `the_local_channel_offers_the_agents_seven_message_tools_and_no_person_actions`：
  断言 `message_action`、`messages` 不在两个数组，方法数为 7/4，写方法均为可读方法子集；
  实跑通过（1 passed）。
- 7 个 MCP 消息工具不变；`pnpm test:mcp` 9/9、`message_tests` 21/21 通过。
- 人员 UI 仍通过 `native_request` 调用 `message_action`（`App.tsx` → `use-messages.ts`），功能不受影响。

### C1：重复语言初始化

`src/crates/host/src/lib.rs` 中重复的 `set_system_chinese` 调用已删除一处，仅保留
`cli::entry`/`hooks::entry` 之前的一处。

### C2：文档注册表键名

`docs/windows-release.md` 改为实际键名：

- 应用键：`HKCU\Software\AgentHUD`（HookOwner）；
- 安装器自身键：`HKCU\Software\Agent HUD\Agent HUD`（安装位置、安装器语言）与空父键。

### C3：报告 Cargo 表述

已更正：`combined.patch` 本身未改 `Cargo.toml`/`Cargo.lock`；Windows 补丁把版本由 0.1.0 提到
1.0.0（`Cargo.toml` 与 `Cargo.lock`），并为 host 增加 Windows-only 的 `agent-hud-lan` 依赖；
无其他依赖变化。报告如实记录：合并快照为提交 `ef8cd31`，本轮 3 个修复文件在暂存区，
安装包由该工作树构建。

### C4：安装包与源码绑定

`provenance.json` 增加：

```json
"source": {"patch": "final-combined.patch",
           "sha256": "4a157891…153a8", "files": 81, "workingTree": true,
           "mergedCommit": "ef8cd310098c3e3e698eb4511f73b2afe736abaf"},
"installerBytes": 42917938,
"installerSha256": "6c92002b…f3e9b"
```

## 4. 合并与冲突（沿用上一轮）

- Windows 打包改动保存为提交 `85bbff3`（相对 8c87ca8 的 39 文件）；在其上
  `git apply --3way combined.patch`（45 文件，基线 8c87ca8）。
- 唯一冲突：`src/packages/app/src/App.tsx` 同一代码块内同时保留 `overlayTitleBar`
  （Windows 原生标题栏隐藏拖拽带）与 `unreadMessages`（消息未读角标）；无冲突标记残留。
- `host/src/lib.rs` 自动合并：`clientHooks` seed、`set_system_chinese` 前置（本轮去重）与
  消息 `wake_collector` 并存。
- `capabilities.json` 的 `messages` 为 `migrated`。
- 未改 macOS 产品行为：`host/src/system/macos.rs` 仅为共享卸载路径新增恒空/恒零桩函数，
  macOS 运行路径不经过；未新增第二套 transcript 解析或 token 记账路径。

## 5. 验证命令与结果（本轮重跑）

| # | 命令 | 结果 |
| --- | --- | --- |
| 1 | `pnpm typecheck` | 通过（8 包） |
| 2 | `pnpm test:ts` | 通过：119 / 0 fail |
| 3 | `pnpm build` | 通过 |
| 4 | `pnpm check:platform` | 通过 |
| 5 | `pnpm check:packages` | 通过 |
| 6 | `pnpm check:test-paths` | 通过 |
| 7 | `pnpm exec prettier --check "src/**/*.{ts,tsx,mjs,css}"` | 通过 |
| 8 | `cargo fmt --all --check` | 通过 |
| 9 | `cargo clippy --workspace --tests --target x86_64-pc-windows-msvc` | 通过，0 条 Rust lint 警告（仅 cc-rs 交叉探测提示） |
| 10 | `cargo test -p agent-hud-core message_tests` | 通过：21 passed / 0 failed |
| 11 | `cargo check -p agent-hud-host --tests` | 通过（20.15s） |
| 12 | `cargo test -p agent-hud-host the_local_channel_offers…` | 通过：1 passed（B1 回归） |
| 13 | `cd /tmp && node --test …/src/apps/mcp/test/*.test.mjs` | 通过：9 / 0 fail |
| 14 | `bash src/tooling/build-windows-cross.sh` | 通过，NSIS 1.0.0 |
| 15 | 干净 8c87ca8 worktree `git apply --check final-combined.patch` | 通过 |
| 16 | `sha256sum -c dist/windows/SHA256SUMS` | 通过 |

## 6. 安装包结构核对

| 文件 | 大小 | 机器类型 | 与源文件哈希 |
| --- | --- | --- | --- |
| `Agent HUD.exe` | 34,238,464 | x64 (0x8664) | 仅 3 字节 Tauri 打包标记 `UNK`→`NSS`，其余一致 |
| `agent-hud-engine.exe` | 18,134,016 | x64 (0x8664) | 完全一致 `2d56a997…9caee` |
| `agent-hud-mcp.exe` | 116,271,104 | x64 (0x8664) | 完全一致 `31f5f815…aa95` |
| 安装器 | 40.93 MiB | NSIS stub 0x14c（正常） | — |

生成的 NSIS 脚本含 `MUI_PAGE_COMPONENTS`、`LangString AgentIntegrations`
（English/SimpChinese）、`WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"`；
安装器版本资源含 `1.0.0`、`Agent HUD`。

## 7. 未验证项与真机清单（C5）

Linux 沙箱无法验证 Windows 运行行为（安装/卸载 UI、WebView2、托盘、多屏缩放、开机自启、
真实客户端 hooks 与消息页/HUD 联调、SmartScreen）：

1. 双击安装逐页检查（Welcome → License → 路径 → Components → 开始菜单 → 进度 → 完成），
   中英文跟随系统语言，无 beta/preview/test 字样。
2. 设置 → 应用出现 Agent HUD 1.0.0（图标、版本、卸载入口）。
3. 首次启动：原生标题栏，侧栏顶部无 44px 空白带。
4. 保留集成：hooks 生效，Claude Code 审批/提问进入 HUD；消息页发送/领取/回复，
   未读角标与 held 卡一致；关闭消息总开关后 7 个消息工具不可用。
5. 取消集成重装：`HKCU\Software\AgentHUD` 不存在，客户端配置未改。
6. 开机自启写入/删除 `HKCU\...\Run\app.agenthud.windows`。
7. 交互与静默卸载：目录、快捷方式、应用列表项、Run 值、产品键、数据、hooks、凭据全清。
8. 静默安装 `/S`、`/NS`、`/D=`、`/R`；升级保留数据与集成；降级被拒绝。
9. 含空格/非 ASCII 路径、双屏不同缩放、断连显示器、托盘、`--mcp` 中继。
10. B1 回归：消息开启时用同用户脚本直连本地通道发 `message_action`，应被拒绝。

## 8. 仍存在的非阻断建议

- 前端 `App.tsx` 以 `navigator.userAgent` 判断 macOS（验收 S1），建议后续改用
  `snapshot.connection.platform`。
- NSIS Section 索引 2 为静态约定（S4），模板升级需同步；已有注释。
- 未签名安装包，SmartScreen 可能提示。
