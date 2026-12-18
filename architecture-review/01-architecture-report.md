# agent-hud-open 架构与代码现状报告（存量改造 · 第一轮）

> 只读梳理，未修改任何产品代码。所有结论均标注依据的文件路径与行号。
> 梳理时间：2026-12-18 ｜ 分支：`trae/agent-e9f72132cdd90d24` ｜ 提交：`8c87ca8`

## 0. 结论摘要

1. **分层是真实存在的，不是文档话术。** `l10n → agents → core → (hud, platform) → runtime → host` 的单向依赖在 `Cargo.toml` 中成立，`core` 不依赖 `platform`，`platform` 不依赖 `runtime`，无环。`pnpm run check:platform` 与 `check:package` 在本地实跑均通过（退出码 0）。
2. **"不得引入第二套 transcript 解析或 token 记账路径"这条边界目前守住了。** 唯一写入路径是 [metering.rs](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/database/metering.rs#L215-L333) 的 `write()`；`--app-channel` 的 engine 明确不建 `Runtime`（[main.rs](file:///workspace/agent-hud-open-a18k2svh/src/crates/engine/src/main.rs#L25-L31)），demo 走同一条记账链。这是本次梳理最重要的正面结论，后续改造不能破坏它。
3. **最大的架构债是"客户端知识回流到 core"。** `core/src/log_files.rs` 有一个 60 行的 `match source` 按客户端 ID 硬编码日志文件名的判定（[log_files.rs#L322-L383](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/log_files.rs#L322-L383)），与 `agents` 描述符的 `sources`/`discovery` 形成两份真相；`platform/src/accounts` 与 `core` 中另有 100+ 处客户端字面量（基线见 [client-literals.json](file:///workspace/agent-hud-open-a18k2svh/src/tooling/client-literals.json)）。这是"18 个 Agent 扩展成本"的直接瓶颈。
4. **第二个结构性风险是全局可变语言状态。** `l10n` 用两个 `AtomicBool`（[lib.rs](file:///workspace/agent-hud-open-a18k2svh/src/crates/l10n/src/lib.rs#L13-L42)）承载全进程语言，并被 304 处 `l10n::text(zh, en)` 调用；`snapshot` 渲染时才 `follow()` 设置（[snapshot.rs#L205](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/snapshot.rs#L205)）。采集线程、账户线程、MCP 线程共享同一开关，语言正确性依赖"谁先渲染"。
5. **表层（host/packages）的问题是粗锁与巨型快照。** 所有 UI/扩展调用都走 `spawn_blocking` + 单一 `Mutex<Backend>`（[lib.rs#L517-L648](file:///workspace/agent-hud-open-a18k2svh/src/crates/host/src/lib.rs#L517-L648)），`cached_snapshot` 也要排在同一次采集之后；快照是 28 键的单体 JSON（[snapshot.rs#L204-L253](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/snapshot.rs#L204-L253)），TS 侧靠 958 行手写 `protocol` 与之对齐（[index.ts](file:///workspace/agent-hud-open-a18k2svh/src/packages/protocol/src/index.ts)）。
6. 建议第一批改造按"**先移所有权（R1）→ 再收全局状态（R4）→ 再拆快照/锁（R3、R6）→ 最后补契约测试（R5）**"推进。完整清单见 [03-refactor-backlog.md](./03-refactor-backlog.md)。

## 1. 盘点范围与方法

| 项 | 说明 |
| --- | --- |
| 范围 | `src/crates/*`（agents/core/platform/runtime/host/hud/lan/share/l10n/engine）、`src/apps`（desktop、mcp）、`src/packages`（app/hud/ui/protocol/engine-client/vite-config）、`src/tooling` 与 `docs/` |
| 方法 | 读 `Cargo.toml` / `package.json` / `lib.rs` 模块声明与文档注释；追踪关键函数调用链；本地运行边界检查脚本；统计规模与测试分布；未构建、未运行 Rust 测试（只读要求） |
| 未覆盖 | `src/tooling/parity-oracle`（Swift 参考实现，需 macOS + Swift）、`docs/parity/*` 的逐条行为对照、运行时性能实测 |

规模（不含 `node_modules`/`target`）：

| 层 | 文件数 | 行数 | 测试数（`#[test]`） |
| --- | ---: | ---: | ---: |
| Rust 合计 | 367 | 98,801 | 611 |
| `agents` | 112 | 25,168 | 213 |
| `core` | 62 | 25,977 | 143 |
| `platform` | 93 | 22,587 | 154 |
| `host` | 45 | 8,989 | 35 |
| `hud` | 9 | 5,762 | 27 |
| `lan` | 18 | 3,978 | 20 |
| `share` | 15 | 1,473 | 9 |
| `runtime` | 6 | 1,030 | 6 |
| `engine` | 1 | 84 | 0 |
| `l10n` | 1 | 62 | 1 |
| TS/TSX 合计 | 211 | 46,190 | 27 个测试文件 |
| `@agent-hud/hud` | 106 | 21,112 | 16 |
| `@agent-hud/app` | 72 | 18,021 | 6 |
| `@agent-hud/ui` | 31 | 2,525 | 4 |
| `@agent-hud/protocol` | 1 | 958 | 0 |
| `@agent-hud/engine-client` | 1 | 128 | 0 |
| `@agent-hud/vite-config` | 2 | 87 | 0 |
| `apps/desktop`（前端） | 1 | 12 | 0 |
| `apps/mcp` | 1 | 569 | 1 |

## 2. 分层架构总览

### 2.1 实际 Cargo 依赖边（来自各 `Cargo.toml`）

```text
l10n  ──────────────┐
                    ▼
agents ──────────► core ──────────► hud
   │                 ▲                 │
   └────► platform ──┘                 │
              │                        │
              └────────► runtime ◄─────┘   （runtime 不依赖 hud；hud 只被 host 用）
                            ▲
        share ──► lan       │
          │                 │
          └────► host ◄─────┘
                  ▲
        apps/desktop（src-tauri，只依赖 host）
        apps/mcp ──► engine-client ──► engine ──► runtime
```

关键点，与 `docs/platform-architecture.md` 的表格一致：

- `core` 的 `Cargo.toml` **不包含** `agent-hud-platform`：域层不反向依赖原生边界。
- `platform` **依赖** `core` 与 `agents`：它消费 `SourceRoot`、`ProviderDiscovery`、`AccountProjection`、`requests::Requests`，并实现 `agents::account::Host`。
- `agents` **依赖** `l10n`，但**不依赖** `core`/`platform`：单客户端解析器不知道账本存在。
- `hud` 依赖 `core`，但只有两处使用（`core::projects`、`core::l10n`），见 [rules.rs#L11](file:///workspace/agent-hud-open-a18k2svh/src/crates/hud/src/presentation/rules.rs#L11) 与 [tools.rs#L852](file:///workspace/agent-hud-open-a18k2svh/src/crates/hud/src/presentation/tools.rs#L852)。
- `runtime` 是唯一组装点：`NativePlatform` + `AgentHudCore` + `AccountService` + `FileChanges` + `hooks`（[runtime/lib.rs#L76-L164](file:///workspace/agent-hud-open-a18k2svh/src/crates/runtime/src/lib.rs#L76-L164)）。

### 2.2 前端包依赖

`apps/desktop`（12 行入口 + Tauri 壳）→ `@agent-hud/app`（页面与设置）→ `@agent-hud/hud`（HUD 视觉/交互/机器人动画）+ `@agent-hud/ui`（格式化与基础件）+ `@agent-hud/protocol`（类型）。
`apps/mcp` → `@agent-hud/engine-client` + `@agent-hud/protocol`。
`@agent-hud/vite-config` 提供 dev 桥（`EngineClient`，standalone 模式）。

`check-package-boundary.mjs` 强制只能通过 `exports` 跨包引用，本地实跑通过。

## 3. 模块职责

### 3.1 `src/crates/agents` — 客户端契约层（25,168 行）

- **职责**：22 个 `Agent` 描述符（[agent.rs#L44-L67](file:///workspace/agent-hud-open-a18k2svh/src/crates/agents/src/agent.rs#L44-L67)，README 表格列 18 个 + GLM + Qoder 三个变体），每个目录含 `transcript.rs`（解析）、`account.rs`（配额/余额读取）、`hooks`/`replies` 的格式知识；公共模型在 `transcript/`（`Log`、`LiveLog`、`Usage`、`TimelineBucket`）。
- **边界**：`lib.rs` 声明"进程、套接字、OS 条件与原生桌面消息不属于本 crate"；账号读取必须通过 `Host` trait（[account.rs#L1-L6](file:///workspace/agent-hud-open-a18k2svh/src/crates/agents/src/account.rs#L1-L6)）。
- **观察**：仍存在直接 `fs::read_dir`/`fs::read`（如 [claude/transcript.rs#L1249](file:///workspace/agent-hud-open-a18k2svh/src/crates/agents/src/claude/transcript.rs#L1249)、`claude/jobs.rs`、`grok/cache.rs`）——仅读"引擎给定的路径"，属可接受范围，但意味着"文件访问全部走 Host"并未真正做到（见 R10）。

### 3.2 `src/crates/core` — 可移植域引擎（25,977 行）

- **职责**：增量读日志（`ingestion.rs`）、源事件身份与去重、token 分类、账本（`database/metering.rs`）、配额/价格/统计、会话与投影（`sessions.rs`、`session_usage.rs`、`session_breakdown.rs`、`snapshot.rs`）。
- **状态**：`AgentHudCore` 有 60+ 字段（[lib.rs#L76-L151](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/lib.rs#L76-L151)），是典型 god object：连接、日志头、解析缓存、投影缓存、统计修订号、账户投影、会话行缓存全在一起。
- **对外**：`request(method, params)` 一个字符串分发表（[lib.rs#L424-L485](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/lib.rs#L424-L485)），这是所有传输层（Tauri / stdio / 本地 socket）共用的唯一入口——设计上是正确的收敛点。

### 3.3 `src/crates/platform` — 原生边界 + Provider 适配（22,587 行）

- **职责**：`os/{macos,windows,linux}` 提供同一组 item（路径、进程、凭据、激活应用），选择器在 [os/mod.rs#L9-L22](file:///workspace/agent-hud-open-a18k2svh/src/crates/platform/src/os/mod.rs#L9-L22) 用 `#[path]` 完成；`accounts/` 是串行账户读取 worker + `Host` 实现；`clients/{codex,deepseek,antigravity}` 是原生 IPC/插件；`hud_tools/` 负责把 MCP 服务与 skill 写进各客户端配置。
- **风险点**：`accounts/mod.rs` 1,508 行单文件，内含 `READERS: [(&str, Reader); 12]` 表（[#L44](file:///workspace/agent-hud-open-a18k2svh/src/crates/platform/src/accounts/mod.rs#L44)）、调度、缓存、HTTP、子进程管理。

### 3.4 `src/crates/runtime` — 组装与生命周期（1,030 行）

- **职责**：构造 `Runtime`（采集锁 `claim_collector`、数据目录迁移 `adopt_earlier_data`、hooks 启动、账户服务、`CollectionGate`），把 `core.request` 包装成产品语义（`open_session`、`answer_request`、`set_setting` 等），并用 `decorate_snapshot` 注入 `platformCapabilities` 与 hooks 状态（[lib.rs#L301-L477](file:///workspace/agent-hud-open-a18k2svh/src/crates/runtime/src/lib.rs#L301-L477)）。
- 同时 `pub use` 大量 platform 模块（`hooks`、`local_tools`、`hud_tools`、`instance`、`claude_plugin`、`deepseek_plugin`），使其成为 host 的唯一门面——好处是 host 不用直接依赖 platform，代价是 runtime 的 re-export 面很宽。

### 3.5 `src/crates/hud` — HUD 规则（5,762 行）

- **职责**：面板布局的规范化、校验与"草稿"（`presentation/rules.rs` 1,352 行、`tools.rs` 855 行、`style_rules.rs` 724 行）、Bot 行为与方向（`bots.rs`）、供应商行（`vendors.rs`）。不打开窗口、不命名 OS。
- **值得保留的约束**：布局校验只在 Rust 一侧存在，TS 只渲染（在 `src/packages` 中未找到 `normalizeLayout`/`misread` 等价实现）。这避免了"第二套布局规则"。

### 3.6 `src/crates/host` — Tauri 宿主（8,989 行）

- **职责**：窗口/托盘/刘海/HUD 原生表面（`hud/{macos,windows,linux}.rs` + `generic.rs`）、采集 worker（`Service`/`Backend`）、本地工具通道（`tools.rs`）、手机分享桥（`phones.rs`）、产品扩展接口（`extension.rs`）、MCP 客户端安装（`mcp_clients.rs`）。
- **并发模型**：一个采集线程（Condvar 唤醒，`DATA`/`REQUEST` 位）、一个协调线程（`coordinator.rs`：HUD 计划、托盘、Bot 方向）、账户 worker（在 platform）、hooks 线程、本地 socket 服务。所有 UI 请求经 `spawn_blocking` 抢同一把 `Mutex<Backend>`。

### 3.7 `src/crates/lan` 与 `share` — 手机端链路

- `lan`：加密监听、配对与授权、光标式 snapshot/changes/events 流；"不解释它承载什么"（[lib.rs#L1-L7](file:///workspace/agent-hud-open-a18k2svh/src/crates/lan/src/lib.rs#L1-L7)）。
- `share`：把快照投影成 `SyncRecord`（配额读数与 token 用量），Linux 无授权存储 → 分享保持关闭（[os/linux.rs](file:///workspace/agent-hud-open-a18k2svh/src/crates/share/src/share/os/linux.rs#L1-L11)）。

### 3.8 `src/apps` 与 `src/packages`

- `apps/desktop`：`main.tsx` 12 行渲染 `@agent-hud/app`；`src-tauri/src/main.rs` 只调用 `agent_hud_host::run_with_context`。
- `apps/mcp`：MCP stdio server（`hud_snapshot`/`hud_sessions`/`hud_session`/`hud_statistics`/`hud_capabilities`/`hud_set_preference` 等），通过 `EngineClient` 以 `--app-channel` 转发到应用内部 socket。
- `packages/app`：设置、会话、统计页面；`packages/hud`：HUD 场景、面板、glow、bots（10 万行级视觉代码集中于此）；`packages/protocol`：958 行手写类型，是 Rust JSON 的唯一 TS 表述。

## 4. 关键数据流

### 4.1 主链：transcript → token 记账 → HUD 展示

```text
①platform/os/*/source_roots()            -> Vec<SourceRoot{path, provider}>
②Runtime::new_with_preferences           -> AgentHudCore::new(roots, data_dir) + FileChanges
③捕获到文件事件 / look() 轮询            -> core.file_changes() -> reads.listing(LogFiles)
④core::ingestion::scan_impl              -> 对每个待读 log：
     checkpoints::read(offset, parser_version)
     read_lines(...) 逐行 JSON
     log.parse(&value)                   <- agents/<client>/transcript.rs
     产出 usage events / marks / live facts
⑤metering::write(db, path, source, ev)   -> usage_meter_event（(contribution,event_key) 幂等 upsert）
                                            usage_meter_bucket（15 分钟增量，含 delta 回滚）
⑥UsageProjection / session_breakdown / session_usage
                                         聚合 totals/timeline/上下文占比/每轮 breakdown
⑦pricing::cost_at + billing_metrics      -> 金额（仅显式关联的 billing route 才计入）
⑧core::snapshot::render_snapshot         -> 单块 28 键 JSON（sessions/quotas/accounts/timeline/
                                            providers/approvals/billing/relays/settings/indexing…）
⑨host::Backend::install_snapshot         -> hud::presentation::Presentation::project_snapshot
                                            （按显示偏好裁剪）→ 事件 hud:snapshot-json 广播
⑩packages/app/lib/use-hud.ts             -> listen("hud:snapshot-json") → React 状态
   packages/hud/src/*                     -> 画 HUD / 面板 / glow / bot
   share::PhoneShare::observe             -> projection → lan → 手机
```

关键实现位置：

| 阶段 | 位置 |
| --- | --- |
| 待读队列与失败退避（30s→300s 指数） | [ingestion.rs#L27-L75](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/ingestion.rs#L27-L75) |
| 逐行读取与解析回调 | [ingestion.rs#L77-L166](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/ingestion.rs#L77-L166) |
| 账本写入（唯一写入口） | [metering.rs#L215-L333](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/database/metering.rs#L215-L333) |
| 保留期裁剪与对齐 | [metering.rs#L191-L213](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/database/metering.rs#L191-L213) |
| 会话/轮次 breakdown | [session_breakdown.rs](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/session_breakdown.rs)、[session_usage.rs](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/session_usage.rs) |
| 快照单体 | [snapshot.rs#L204-L253](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/snapshot.rs#L204-L253) |
| 快照变更判定 | [snapshot.rs#L84-L128](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/snapshot.rs#L84-L128) |
| 前端订阅 | [use-hud.ts#L75-L165](file:///workspace/agent-hud-open-a18k2svh/src/packages/app/src/lib/use-hud.ts#L75-L165) |

### 4.2 账户/配额链

`agents/<client>/account.rs::read(&dyn Host)` → `platform::accounts` 的 Host（Keychain / Credential Manager / HTTP / 子进程 `/usage` 之类）→ `Reading{quotas,billing,account,services}` → `AccountProjection` → `core` 的 `quota_rows`/`billing_rows`。串行 worker 与节流（300s 静默 / 150s 运行中 / 每账户 ≥60s）在 [accounts/mod.rs](file:///workspace/agent-hud-open-a18k2svh/src/crates/platform/src/accounts/mod.rs#L1-L5) 注释与 `READERS` 表。

### 4.3 请求/审批/提问链

各客户端 hooks（`platform/src/hooks`，per-OS 回调通道）→ `core::requests::Requests`（票据、10 分钟 hold、评审者门）→ 快照 `approvals` → HUD 卡片 → `answer_request` → agents 的回复通道（hook 回调 / 原生 responder / 写入会话）。这条链只有一处 `Requests` 所有权，符合 `docs/agent-contract.md`。

### 4.4 MCP / 工具链（三跳）

```text
Agent(MCP client) ──stdio──► apps/mcp (node) ──EngineClient──► engine --app-channel
                                                                   │
                                                         local_tools socket
                                                                   ▼
                                                     host::tools → Runtime::local_query
```

`--app-channel` 分支不 claim collector、不建 `Runtime`（[engine/main.rs#L10-L31](file:///workspace/agent-hud-open-a18k2svh/src/crates/engine/src/main.rs#L10-L31)），所以不存在第二个采集者；开发态（`vite-config/dev-bridge.ts`）才以 standalone 模式自行 `claim_collector`。设计正确，但**三种帧格式**（Tauri 命令、JSON-lines stdio、本地 socket JSON）各自做一次错误映射（见 R7）。

## 5. 跨层依赖与架构边界风险

严重度：**P0** = 阻碍扩展或违反明确规则；**P1** = 结构性技术债；**P2** = 可维护性/一致性。

### R1（P0）客户端知识回流到 `core`：日志识别规则的第二份真相

- 证据：[core/src/log_files.rs#L322-L383](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/log_files.rs#L322-L383) 的 `accepts_source()` 用 `match source` 为 claude/codex/deepseek/qwen/kimi/openclaw/antigravity/grok-cli/copilot… 逐条写死文件名与目录约束。
- 为什么是问题：`docs/agent-contract.md` 规定"每个客户端只描述一次"，文件识别属于客户端事实；现在新增/调整一个客户端要同时改 `agents/<id>/mod.rs` 的 `sources` **和** `core/src/log_files.rs`，漏改的表现是"会话在但 token 为 0"，很难被发现（无编译期约束）。
- 影响面：所有 22 个描述符的日志发现；`log_files.rs` 里还有 [第 286 行](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/log_files.rs#L286) 的 `source == "codex"` 归档特判、[第 312 行](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/log_files.rs#L312) 的 `matches!(*source, "claude" | "codex")` 隐藏目录特判。

### R2（P1）账本层出现客户端计费特判

- 证据：[metering.rs#L620-L627](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/database/metering.rs#L620-L627) `if source != "deepseek" { return Ok(None) }`。
- 为什么是问题：计费区域（国际/中国双币）是"账户与定价"的知识，放在账本聚合里会让第二个双币供应商必须改账本。`pricing::Region` 已经能表达这件事，此处是历史捷径。
- 影响：DEEPSEEK 专属金额列（`account_cost`）与 `billing_metrics` 的边界含糊。

### R3（P1）快照单体 + 变更判定靠全字段哈希

- 证据：[snapshot.rs#L204-L253](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/snapshot.rs#L204-L253) 一次性构造含 28 个顶层键的 JSON；[render_key()](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/snapshot.rs#L106-L128) 把 `self.settings` 整个序列化后哈希，并把 `reads.pending.len()` 等 10 余项拼进一个 u64。
- 为什么是问题：任何新 surface（例如只给手机用的字段）都必须挤进同一结构；`settings` 字符串哈希使"设置里任何一个不相关键变化"都触发重渲染；`changesOnly` 的语义依赖这把哈希的完备性，漏一项就出现"界面不刷新"或"过度刷新"两类缺陷。
- 观察：`host` 侧还有第二层 `same_snapshot()`（[lib.rs#L161-L171](file:///workspace/agent-hud-open-a18k2svh/src/crates/host/src/lib.rs#L161-L171)）再比一次键值——两层变更判定叠加。

### R4（P0）全局可变语言状态

- 证据：[l10n/src/lib.rs#L13-L42](file:///workspace/agent-hud-open-a18k2svh/src/crates/l10n/src/lib.rs#L13-L42) 两个 `AtomicBool`；304 处 `l10n::text(zh, en)` 调用点（`platform/accounts/credentials.rs` 25 处、`agents/deepseek/account.rs` 25 处为最多）；`snapshot` 渲染时才 `follow()`。
- 为什么是问题：
  1. 语言是"进程当前值"，而账户读数在 worker 线程生成、MCP 响应在 socket 线程生成；同一份缓存中的文案语言取决于生成时刻的全局值。
  2. 无法对同一请求并行渲染两种语言（导出、测试夹具、手机端语言偏好）。
  3. 单元测试共享全局状态，`cargo test` 并行时语言相关的断言天然脆弱（现有 [l10n 测试](file:///workspace/agent-hud-open-a18k2svh/src/crates/l10n/src/lib.rs#L44-L61) 用单线程串行规避）。
  4. TS 侧另有一套 `say(language, zh, en)` 与 `FormatSettings`（14 个文件），两套机制无法互相校验。

### R5（P1）TS 协议类型与 Rust JSON 无契约校验

- 证据：`packages/protocol/src/index.ts` 958 行手写类型；快照由 Rust `json!` 直接产出（无 schema 生成）；唯一共享物是 `packages/protocol/capabilities.json`（被 Rust `include_str!` 引用，见 [snapshot.rs#L252](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/snapshot.rs#L252)）。
- 后果：Rust 侧改名/增删字段时 TS 只在运行期表现为 `undefined`；`hud` 包 21k 行视觉代码大量消费这些字段，回归通常靠肉眼。
- 注意：没有发现 TS 重新计算 token 总额（仅在展示层相加已给定的 `tokens` 字段，如 [ProviderCard.tsx#L376](file:///workspace/agent-hud-open-a18k2svh/src/packages/app/src/statistics/ProviderCard.tsx#L376)），所以不构成"第二套记账"。

### R6（P1）`host` 单一粗锁与采集线程竞争

- 证据：`Backend { runtime, snapshot, ... }` 被一把 `Mutex` 包住（[lib.rs#L32-L42](file:///workspace/agent-hud-open-a18k2svh/src/crates/host/src/lib.rs#L32-L42)）；采集线程在执行 `runtime.request(...)` 期间持有该锁；`cached_snapshot`、`native_request`（含扩展回调 `query`/`snapshot`）都在抢同一把锁（[lib.rs#L296-L320](file:///workspace/agent-hud-open-a18k2svh/src/crates/host/src/lib.rs#L296-L320)、[#L635-L648](file:///workspace/agent-hud-open-a18k2svh/src/crates/host/src/lib.rs#L635-L648)）。
- 后果：一次大目录首轮索引（`indexing` 期间读 2s 一轮）会让设置页/扩展调用排队；`CollectionGate` 只解决"账户读取与采集互斥"，没解决"UI 读取与采集互斥"。
- 现状缓解：`snapshot` 走事件推送 + `cached_snapshot` 冷启动，实际卡顿被掩盖；扩展接口若同步回调 `snapshot()`，在保存面板时按注释固定"Backend → Presentation"锁序（[lib.rs#L615-L616](file:///workspace/agent-hud-open-a18k2svh/src/crates/host/src/lib.rs#L615-L616)），说明作者已意识到锁序问题。

### R7（P2）三种传输各自做错误映射与能力判断

- 证据：`engine/main.rs` 把 `Err(String)` 包成 `{"error":{"code":"operation_failed","message":...}}`；`host::native_request` 直接返回 `Result<Value, String>`；MCP 侧再包一层 `isError` 文本（[apps/mcp/src/index.ts#L43-L66](file:///workspace/agent-hud-open-a18k2svh/src/apps/mcp/src/index.ts#L43-L66)）。
- 后果：错误码不统一（`operation_failed` / `tools_unavailable` / 纯字符串），前端只能按文案判断；`l10n` 全局语言又让错误文案在传输层被二次翻译。

### R8（P2）目录与文件职责错位

- [core/src/presentation/](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/presentation) 目录下只有 `tests.rs`，实际模块是 `core/src/presentation.rs`；`session_breakdown.rs` 与 `session_usage.rs` 命名并列但前者是"按会话取数+缓存"、后者是"按会话计算 breakdown"，职责差一层。
- 影响：新人按目录理解结构会误判；不影响运行。

### R9（P2）i18n 覆盖无守门

- 304 处 Rust 双语字面量 + 14 个 TS 文件的语言三元判断，没有"未翻译字符串"检查；`check:clients` 只检查客户端 ID 字面量，不检查文案。新增文案漏写英文时只能靠人工。

### R10（P2）`agents` 的文件访问未完全走 `Host`

- 证据：`claude/transcript.rs`、`claude/jobs.rs`、`grok/cache.rs`、`transcript/kept_names.rs` 直接 `fs::read`/`read_dir`。
- 影响：Windows 路径物理性（UNC、长路径、大小写）由各解析器各自处理；目前 `log_files_windows.rs` 有专门处理，但 `agents` 里是自己的读法，容易出现"列表能看到、解析读不到"的分裂。

### R11（P2）`hud` 对 `core` 的窄依赖

- `hud/src/presentation/rules.rs` 用 `core::projects` 判断项目名、`tools.rs` 用 `core::l10n::system_chinese()`。这使"纯规则层"实际链接了整个域引擎（编译期耦合，且 `hud` 测试必须拉 `core`）。

### R12（P3）文档与实现的轻微漂移

- README 表格 18 个客户端，`Agent::ALL` 有 22 项（含 GLM、qoder/qoder-cn/qoder-work）；`docs/platform-architecture.md` 的能力表与 `share/os/linux.rs` 的"无授权存储"一致，但 README 未提 Linux 分享不可用。
- `docs/session-data.md` 描述的 `turnBars` 缓存语义实现于 `session_breakdown::SessionRows`，文档与代码一致。

## 6. 应当保留的架构约束（改造时的红线）

1. `core` 不得依赖 `platform`/`host`/`tauri`；`platform` 不得依赖 `runtime`。
2. OS 分支只能出现在 `platform/src/os/{macos,windows,linux}`、`lan/src/os`、`share/src/share/os`、`host/src/{hud,shell,system,capture,screens}/<os>.rs`，以及 `#[cfg]` 选 `mod`/`use` 的选择器行。CI 的 `check-platform-boundary.mjs` 已在守。
3. token 记账唯一入口是 `metering::write`；`data_version`/`PARSER_VERSION` 变更必须"加新行、不改旧行"（[transcript/mod.rs#L22-L46](file:///workspace/agent-hud-open-a18k2svh/src/crates/agents/src/transcript/mod.rs#L22-L46)）。
4. 客户端行为只在 `agents/<id>/` 描述；`docs/agent-contract.md` 是契约文本。
5. 布局校验只在 `hud`（Rust），TS 只渲染。
6. `engine --app-channel` 只能是传输层，不得构造 `Runtime`。

## 7. 验证方式（本次梳理）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| OS 边界 | `node src/tooling/check-platform-boundary.mjs` | 通过（exit 0） |
| 前端包边界 | `node src/tooling/check-package-boundary.mjs` | 通过（exit 0） |
| 未改代码 | `git status --porcelain` | 空 |

本次**未**执行 `cargo check/test`、`pnpm build`（只读梳理，且 Linux 侧需 webkit2gtk 等系统依赖）。改造落地后建议的验收命令：

```bash
pnpm run check          # format + typecheck + build + 五道边界/契约检查 + cargo check
cargo test --workspace --locked --no-fail-fast
node src/tooling/check-clients.mjs --strict
```

## 8. 延伸阅读

- 交互式架构与数据流图：[02-architecture-map.html](./02-architecture-map.html)
- 第一批改造清单：[03-refactor-backlog.md](./03-refactor-backlog.md)
- 仓库内既有权威文档：[docs/platform-architecture.md](file:///workspace/agent-hud-open-a18k2svh/docs/platform-architecture.md)、[docs/agent-contract.md](file:///workspace/agent-hud-open-a18k2svh/docs/agent-contract.md)、[docs/session-data.md](file:///workspace/agent-hud-open-a18k2svh/docs/session-data.md)
