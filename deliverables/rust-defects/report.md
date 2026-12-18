# Rust 缺陷修复报告（2 项）

- 基线：`agent-hud-open` main，提交 `8c87ca8`
- 分支状态：工作区未提交改动，patch 为 `git diff`（`rust-defects-8c87ca8.patch`）
- 范围：只改 `src/crates/core/src/source_db/tests.rs` 与 `src/crates/host/src/lib.rs`，未改生产解析/记账代码
- 环境：沙箱无 rustc/cargo/cc/pkg-config；Rust 1.90 由 rustup 安装，C 工具链用 zig 做 cc/ar 垫片（细节见“验证”末尾）

## 1. `source_db::tests` opencode 用例：`usage.total` 对、`calls` 空

**结论：测试夹具的时间戳已滑出记账保留窗口，不是调用明细映射缺失，也没有生产数据需要补写。**

根因链：

- `metering::write` 只写入 `event.at >= retention_cutoff(now)` 的事件（`src/crates/core/src/database/metering.rs:215-225`）；`retention_cutoff` = now − 31 天（`RETENTION_MS`，对齐 15 分钟）。
- 夹具 `message()` 把 `time.created` 固定为 `1_792_470_000_000`，即 `2026-10-20T04:20:00Z`。当前日期 2026-12-18，cutoff ≈ 2026-11-17，因此这些调用根本不会写进 `usage_meter_event`。
- `usage.total` 来自日志/检查点的累计（`source_db.rs:347` 的 `count_timed_source` 更新 `log.usage`），不读 ledger；`calls` / `callsTotal` 来自 `metering::session_calls`（`sessions.rs:725`），读 `usage_meter_event`。于是表现正是“总量正确、明细为空”。
- 3 个失败恰好都断言调用明细（`tests.rs:79`、`:120`、`:198`），其余用例不查 ledger 或使用 `Utc::now()` 相对时间，所以 7 过 3 败。

**修复**：新增 `recent()`（now − 60s，落在保留窗口内）；`message()` 的 `created/completed` 改为基于它；`opencode_rebuilds_an_old_reader_checkpoint_without_a_source_change` 中模拟旧记账的 `count_source` 时间也改为 `recent()`。断言期望值未改，未伪造 ledger 行，只把夹具移回产品保留窗口内；生产代码未动。

基线证据（修复前）：`source_db::tests` → `7 passed; 3 failed`，失败点均为 `calls` / `callsTotal` 期望 1、实际 0。修复后：`10 passed; 0 failed`。

## 2. 语言设置位于 `cli::entry` / `hooks::entry` 之后

**路径更正**：任务所写 `src/apps/desktop/src-tauri/src/lib.rs` 在本仓库不存在；桌面 crate 只有 5 行 `main.rs` 调用 `agent_hud_host::run_with_context`，实际代码在 `src/crates/host/src/lib.rs`（原 843-858 行）。按实际位置说明与修复。

**确认**：`run_with_options` 先用 `cli::entry`（`--mcp` relay）和 `hooks::entry`（hook 子进程）处理参数，两者命中时立即 `std::process::exit`；原第 858 行的 `set_system_chinese` 在这些进程里永远不会执行。`l10n` 的 `SYSTEM_CHINESE` 默认 `false`（`src/crates/l10n/src/lib.rs:13-24`），所以这些进程看到的系统语言恒为英文，与 l10n 文档“host 在启动时告诉一次系统语言”的约定不符。

**修复**：把 `set_system_chinese(shell::system_prefers_chinese())` 移到收集参数之后、两个 entry 之前，并加 3 行注释说明顺序原因。

**为何不改变 GUI 进程行为**：

- 该调用唯一的副作用是写 `l10n` 的原子变量，不读设置、不建 Runtime/Core、不产生输出。
- GUI 路径上 `cli::entry` / `hooks::entry` 都返回 `None`；`demo::wanted` / `demo::script` 只解析参数（失败时 `eprintln!` 硬编码英文）。旧位置之前没有任何 Core 或快照运行。
- `l10n::follow` 只在 Core 的 `render_snapshot` 里按 Language 设置读取该偏好（`snapshot.rs:205`），前移不改变 GUI 读到的值；调用仍在 `instance::claim` 与 Tauri builder 之前。
- `instance::unavailable` / `refuse` 的启动告警直接用 `shell::system_prefers_chinese()`，不经过 `l10n`，不受影响。
- `shell::system_prefers_chinese()` 三平台实现均为只读查询（Windows `GetUserDefaultUILanguage`、macOS `NSLocale`、Linux 环境变量），无副作用。

**观察（按“不扩大范围”未改）**：`cli::entry` 的 “The installed MCP relay is missing…” 以及 `hooks::entry` 的 unavailable-installer 两条提示本身是硬编码英文，本次前移不会改变它们；如需彻底中文化需单独处理。

## 验证

| 命令 | 结果 |
| --- | --- |
| `cargo fmt --all --check` | 通过 |
| `cargo clippy -p agent-hud-core --tests --locked --offline` | 通过，无告警 |
| `cargo test -p agent-hud-core --locked --offline` | 通过：138 lib + 1 parity；`source_db::tests` 10/10（基线 7/3） |
| `cargo clippy -p agent-hud-host --tests --locked --offline` | 通过（1m08s），无告警 |
| `cargo check -p agent-hud-host --locked --offline` | 通过（3m27s） |

未跑 `cargo test -p agent-hud-host`：沙箱没有 GTK/WebKit 开发包，测试二进制无法链接；`check`/`clippy` 已完成 `lib.rs` 的类型检查与告警检查。

环境复现说明：

- 无系统 `cc`/`ar`/`pkg-config`。`cc`、`ar` 垫片分别调用 `zig cc -target x86_64-linux-gnu.2.38` 与 `zig ar`，并过滤 cc crate 传入的 `--target=<triple>`、`-fuse-ld=lld`、`-Wl,--no-undefined-version`。
- 目标用 glibc 2.38 而不是 2.28：2.28 的旧 stat ABI 会让 bundled SQLite 在本机 glibc 2.41 上新建数据库返回 `SQLITE_CANTOPEN`（14），与本次改动无关。
- host 的 `check`/`clippy` 使用一个只回答版本号的 `pkg-config` 占位脚本，仅用于通过 GTK/WebKit 的探测；不链接、不运行，不影响类型检查结论。

## 未做项

- 未改 `core/src/database/mod.rs` 迁移骨架、`platform/src/os/*`、transcript 解析、usage/metering 记账、`requests.rs`、`lan/share`、布局 schema。
- 未新增 `cfg(target_os)` 分支，未新增第二套 transcript 解析或 token 记账路径。
- 未改调用明细映射：ledger 里确实没有行，映射没有缺失。
- 未处理上述两条硬编码英文提示，未做 GUI 手测（沙箱无 GTK/WebKit 运行环境）。
