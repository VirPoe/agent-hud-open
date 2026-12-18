# 存量改造第一轮（Rust 核心侧）报告

范围：`src/crates/{core,runtime,agents,engine}`。
约束遵守情况：未改 `src/packages/protocol` 或任何 RPC/JSON 契约；未新增 transcript 解析或 token 记账路径（改动都发生在既有路径内部）；未触碰 `platform/src/os/*`，无 OS 分支。

## 1. 代码健康基线

### 1.1 环境（初始不可用，已就地补齐）

| 项 | 初始状态 | 处理 |
| --- | --- | --- |
| Rust 工具链 | 无 `rustc`/`cargo` | 用官方源安装 1.90.0（`rustfmt` + `clippy`）；镜像变量 `RUSTUP_DIST_SERVER=mirrors.aliyun.com` 返回 403，显式覆盖为 `static.rust-lang.org` |
| C 工具链 | 无 `cc`/`gcc`/`clang`，无 `libc6-dev`（`crt1.o`、`stdio.h` 均缺失），无 root | 用 `zig 0.14.1`（pip wheel）做 `cc` 垫片：`zig cc -target x86_64-linux-gnu.2.28`，并过滤 rustc/cc crate 传入的 `--target=<triple>`（zig 不识别该形式） |
| 依赖 | 无 registry 缓存 | `cargo fetch --locked` 完成（含 `tao` GitHub fork，Cargo.lock 未变） |

结论：`cargo fmt/clippy/test` **可以真跑**，不是静态审查替代。

### 1.2 fmt

```
cargo fmt --all --check          # 改动前：通过；改动后：通过
```
仓库 `src/crates` 与 `src/apps` 下 367 个 `.rs` 文件逐文件 `rustfmt --check` 也全部通过（`json!` 宏内长行由 rustfmt 自行保留，不是漏格式化）。

### 1.3 clippy

```
cargo clippy -p agent-hud-agents -p agent-hud-core -p agent-hud-runtime -p agent-hud-engine --tests --locked
```
- 目标 4 个 crate：**0 告警**（改前改后一致）。
- 唯一告警来自依赖 crate `agent-hud-platform`：`src/crates/platform/src/accounts/credentials.rs:357` 3 条 `clippy::nonminimal_bool`（同一处布尔表达式被反复建议简化）。属 platform 负责范围，本轮未改，仅记录。

### 1.4 test

```
cargo test -p agent-hud-agents -p agent-hud-core -p agent-hud-runtime -p agent-hud-engine --locked
```
- `agent-hud-agents`：212 passed
- `agent-hud-runtime`：5 passed
- `agent-hud-engine`：0 + 3 passed（`tests/instance.rs`）
- `agent-hud-core`：135 passed / **3 failed**

失败用例（均为 `source_db::tests` 下的 opencode 用例）：
- `opencode_reloads_updated_messages_and_session_metadata`
- `opencode_new_table_replaces_existing_legacy_events_for_its_sessions`
- `opencode_rebuilds_an_old_reader_checkpoint_without_a_source_change`

已用 `git stash` 在**干净工作树**上复现同样 3 条失败（7 passed / 3 failed），因此属**既有问题，与本次改动无关**。表现：opencode 会话的 `totals`/`usage.total` 正确，但 `session_detail.calls` 长度为 0（记账有、通话行缺失），疑似 opencode source_db 通话抽取在 Linux 下的既有缺陷，建议单独立项。

## 2. 本轮实际修复（3 处，均为低风险）

### 2.1 `core/src/log_files.rs:264` `stamp()`：同一 `-wal` 侧车文件被 stat 两次

问题：`stamp()` 对 `source_db` 类型的日志（sqlite）先为 `length` 调一次
`fs::metadata(format!("{}-wal", path.to_string_lossy()))`，再为 `modified` 用完全相同的
`format!` 和 `fs::metadata` 再调一次。`stamp()` 是枚举/对比热路径：`walk()` 对每个发现
的文件、`stale()` 对每个打开中的日志、`refresh()` 对每次变更复检都会调用它，等于每次
两倍 stat 系统调用 + 两次路径字符串分配。

改动：一次 `source_db::accepts` 判定、一次 `format!`、一次 `fs::metadata`，长度与修改时间
共用结果；`length` 分支改为 `if database` 以保持原有分支优先级（不与 codex 压缩包分支
交叉）。语义完全等价（`-wal` 不存在时长度加 0、修改时间不参与 `max`）。

### 2.2 `agents/src/transcript/log.rs:319` `restore_buckets()`：为遍历深拷贝全部 turn

问题：`for turn in self.turns.clone()` 只为在 `&mut self` 上调用 `note_bucket`，把最多
`MAX_TURNS = 128` 个 `serde_json::Value` turn（含 message 文本）整份深拷贝一遍。
`checkpoints::read()` 每加载一个解析检查点就调用一次，启动/重索引时按日志数放大。

改动：`std::mem::take(&mut self.turns)` 移出、按引用累加、再放回。不新增任何记账路径，
只是去掉一次无意义的深拷贝。

### 2.3 `agents/src/transcript/live.rs:228` `head()`：先整份 clone 再丢弃

问题：`let mut head = self.clone()` 会连 `turns`（≤32 个 `Turn`，含文本）、
`completed_responses`、`activity` 全部克隆，随后只保留最后一个 turn 并清空
`completed_responses`/`owned_claude_id`/`inherited_through`。写检查点时按日志逐个调用。

改动：改为显式结构体字面量，只克隆保留字段，`turns` 直接取最后一个，
`completed_responses` 用空 `VecDeque`。字段缺失由编译器强制检查，与原来的
"clone 后覆盖" 逐字段等价（含 `final_answer`、`activity`）。

## 3. 验证命令与结果（改动后）

```
cargo fmt --all --check
# 通过

cargo clippy -p agent-hud-agents -p agent-hud-core -p agent-hud-runtime -p agent-hud-engine --tests --locked
# 目标 4 crate 0 告警；仅 platform/accounts/credentials.rs 3 条既有 nonminimal_bool

cargo test -p agent-hud-agents -p agent-hud-core -p agent-hud-runtime -p agent-hud-engine --locked
# agents 212 passed；runtime 5 passed；engine 3 passed
# core 135 passed / 3 failed（与干净树基线完全相同的 3 条 opencode 既有失败）
```

说明：`target/` 为本地构建缓存（`.gitignore` 已忽略，未纳入 patch）。

## 4. 发现但本轮未改（供下一轮排期）

1. `core/src/hook_events.rs:510`：`existing.contains(&(source.clone(), id.clone()))`
   为一次集合查询克隆两个 `String`。改成借用比较会退化为 O(n)，改成新 key 类型会外溢到
   调用方，收益/风险比不佳，暂不动。
2. `core/src/sessions.rs:383-415`：每次过滤对每条会话调用两次 `projects::project_id`
   （全局 Mutex 缓存 + `String` 克隆）。可在闭包内算一次复用，属纯优化，但涉及列表过滤
   语义，建议与前端联调时一起改。
3. `core/src/sessions.rs:409`：搜索对每条会话的每个字段做 `to_lowercase()` 分配。去掉
   分配需要自定义 Unicode 大小写折叠，存在行为差异风险，不建议现在动。
4. `core/src/requests.rs:301` `set_hold_ms`：改写 pending 截止时间但未递增 `revision`
   （其他变更路径都会递增）。影响仅限"改审批等待时长后已在等待的卡片到期时间不刷新"，
   属真实但很轻的缺陷，可下一轮补 `revision` 递增 + 唤醒。
5. `platform/src/accounts/credentials.rs:357`：3 条 `nonminimal_bool`（不属本轮范围）。
6. 上述 3 条 opencode `source_db` 测试失败：既有问题，建议单独立项排查 `session_detail.calls`
   为空。

## 5. 结论

- 健康基线：fmt 通过、目标 crate clippy 零告警、测试除 3 条既有失败外全绿。
- 本轮改动 3 处，均在既有代码路径内做去重 I/O、去深拷贝，无契约变更、无新增解析/记账路径、无 OS 分支。
- 风险：改动前后 fmt/clippy/test 结果一致，`core` 失败集合与干净树完全相同。
