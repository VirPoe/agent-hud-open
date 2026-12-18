# 第一批改造清单（按优先级排序）

> 评审依据见 [01-architecture-report.md](./01-architecture-report.md) 的风险编号 R1–R12。
> 工作量按"熟悉该层的 1 名开发"估算，单位人日；风险指"改坏的可能与暴露面"，不是难度。
> **第一批 = P0 + P1（第 1–6 项）；P2/P3 留作第二批，先记录不排期。**

| # | 优先级 | 事项 | 主要文件 | 工作量 |
| --- | --- | --- | --- | --- |
| 1 | P0 | 客户端日志识别规则下沉到 `agents` 描述符 | `core/src/log_files.rs`、`agents/src/agent.rs` | M（2–3d） |
| 2 | P0 | 语言状态去全局化（分批） | `l10n/src/lib.rs` 及 304 处调用 | L（5–8d，可拆 3 批） |
| 3 | P1 | 快照按 surface 拆分 + 变更判定收敛 | `core/src/snapshot.rs` | M（3–4d） |
| 4 | P1 | `host` 的 `Backend` 粗锁拆分 | `host/src/lib.rs` | M（2–4d） |
| 5 | P1 | TS 协议与 Rust JSON 的契约测试 | `packages/protocol/src/index.ts`、`src/fixtures` | M（2–3d） |
| 6 | P1 | DeepSeek 计费特判移出账本 | `core/src/database/metering.rs` | S（0.5–1d） |
| 7 | P2 | 统一三种传输的错误码 | `core`/`runtime`/`engine`/`host`/`apps/mcp` | M（2–3d） |
| 8 | P2 | 拆 5 个 god 文件 | 见下 | S（每个 0.5–1d） |
| 9 | P2 | 目录/命名错位清理 | `core/src/presentation/` 等 | S（0.5d） |
| 10 | P2 | i18n 覆盖守门 | `src/tooling/*` | S（1d） |
| 11 | P2 | `hud` 对 `core` 依赖收窄 | `hud/src/presentation/{rules,tools}.rs` | S（1d） |
| 12 | P3 | `agents` 文件访问收口到 `Host` | `agents/src/{claude,grok,transcript}` | M（3–5d） |
| 13 | P3 | 文档与实现对齐（22 vs 18、Linux 分享） | `README.md`、`docs/*` | S（0.5d） |

---

## 1. P0 · 客户端日志识别规则下沉到 `agents` 描述符（R1）

- **文件**
  - [src/crates/core/src/log_files.rs#L322-L383](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/log_files.rs#L322-L383)（`accepts_source` 的 `match source`）
  - 同文件 [#L286](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/log_files.rs#L286)（codex 归档）、[#L312](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/log_files.rs#L312)（claude/codex 隐藏目录）
  - [src/crates/agents/src/agent.rs#L11-L41](file:///workspace/agent-hud-open-a18k2svh/src/crates/agents/src/agent.rs#L11-L41)（`Agent` 描述符）
- **问题**：日志文件名/目录约束（`rollout-*.jsonl(.zst)`、`wire.jsonl`、`events.jsonl`、`session.v*.jsonl`、openclaw 的 `agents/*/sessions`……）写在域层 `core`，与 `agents/<id>/mod.rs` 的 `sources` 是两份真相。新增客户端或客户端改文件名时，两处不同步的故障表现是"会话可见、token 为 0"（静默）。
- **建议**
  1. 在 `Agent` 上增加 `pub accepts: fn(&Path) -> bool`（或声明式 `Accept { suffix, stem_prefix, required_component, excluded_component }` 列表），把 `accepts_source` 的 12 个分支逐条搬进 `agents/<id>/mod.rs`。
  2. `core/src/log_files.rs` 改为 `by_id(source).map(|a| (a.accepts)(path)).unwrap_or(default_jsonl)`，只保留通用回退。
  3. `source_db::accepts`（SQLite/protobuf 源）同样下沉，`agents/sqlite.rs` 已有判定能力。
- **风险**
  - 中高：改动直接决定"读哪些文件"，错一个分支就少统计某个客户端的历史。
  - 缓解：改造前先把现有 `accepts_source` 的分支写成表驱动测试（输入路径 → 期望布尔），搬迁后对同一张表跑通；再跑 `cargo test -p agent-hud-core -p agent-hud-agents` 与 `check-clients.mjs --strict`（该脚本会统计 `core` 里的客户端字面量，数量应下降）。
  - 注意：`client-literals.json` 是带计数的基线，下降后需 `--update`，否则 `--strict` 会把"变少"也当差异（需确认脚本语义后再更新基线）。
- **验收标准**
  - `core/src/log_files.rs` 中不再出现任何客户端 ID 字面量（`grep -c '"claude"\|"codex"\|...' = 0`）。
  - 新增一个客户端的日志识别只改 `agents/<id>/mod.rs` 一处。
  - 现有 core/agents 测试全绿；`check-clients --strict` 通过且 `client-literals.json` 中 core 条目归零。

## 2. P0 · 语言状态去全局化（R4）

- **文件**：[src/crates/l10n/src/lib.rs#L13-L42](file:///workspace/agent-hud-open-a18k2svh/src/crates/l10n/src/lib.rs#L13-L42)；调用点 304 处，集中在 `platform/src/accounts/credentials.rs`（25）、`agents/src/deepseek/account.rs`（25）、`platform/src/hooks/install.rs`（18）、`agents/src/coding_plans/parse.rs`（14）、`agents/src/codex/account.rs`（14）、`core/src/database/metering.rs`（10）；TS 侧 14 个文件用 `language === "zh"` / `say()`。
- **问题**：语言是进程级 `AtomicBool`，由"最后一次快照渲染"写（[snapshot.rs#L205](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/snapshot.rs#L205)）。账户 worker、MCP socket 线程产出的文案语言取决于时序；无法同请求多语言；测试共享全局态。
- **建议（分三批，每批可独立合并）**
  1. **批一（低风险）**：`l10n` 增加显式 `Language` 值类型与 `text_in(language, zh, en)`；把 `core`/`hud` 内"渲染期"调用改为传 `self.language()`，`snapshot` 不再 `follow()` 全局，而是把 `Language` 存进 `AgentHudCore` 字段。
  2. **批二**：`platform/src/accounts` 与 `agents/*/account.rs` 的 `Reading.notice` 改为返回"结构化原因码 + 参数"，由 `core` 在渲染时翻译。这一步同时消掉"缓存里存死语言"的问题。
  3. **批三**：删除 `l10n::{follow, chinese, text}` 全局 API，`text()` 要么需要 `Language` 参数，要么仅限 `host` 启动期一次（保留一个 `bootstrap_language()`）。
- **风险**
  - 高：全仓 304 处改动 + 5 个 crate 交叉引用，容易漏改导致某处语言不跟随设置（功能可测但点位分散）。
  - 缓解：批一不改任何对外 JSON 形状；每批都能独立回滚；用现有 `l10n` 单测改造为显式传参后，加一个"并发渲染两种语言"的回归测试替换原来的串行测试。
  - 注意：`docs`/parity 行为要求"文案在生成时刻定语言"（[lib.rs#L6-L9](file:///workspace/agent-hud-open-a18k2svh/src/crates/l10n/src/lib.rs#L6-L9)），批二会改变这一点，需在 `docs/parity` 里记为 `deliberate` 而不是 `differs`。
- **验收标准**
  - `l10n` 中不再有 `static … AtomicBool`（或仅剩 bootstrap 用途）。
  - 新增测试：同一 `AgentHudCore` 实例以两种语言各渲染一次，输出文案分别为中/英，且互不影响。
  - `cargo test --workspace` 在默认并行下稳定（不再依赖测试串行）。

## 3. P1 · 快照按 surface 拆分 + 变更判定收敛（R3）

- **文件**：[core/src/snapshot.rs#L204-L253](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/snapshot.rs#L204-L253)（28 键单体）、[#L106-L128](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/snapshot.rs#L106-L128)（`render_key` 对 `settings` 全串哈希）、[host/src/lib.rs#L161-L171](file:///workspace/agent-hud-open-a18k2svh/src/crates/host/src/lib.rs#L161-L171)（第二层 `same_snapshot`）。
- **问题**：所有消费方（设置页、HUD 窗口、托盘、手机分享、MCP）共享同一结构；`render_key` 里 `self.settings.to_string().hash()` 让任意设置变化都触发全量重渲染，而漏加一项就出现"该刷新却不刷新"。两层变更判定叠加，语义难以推理。
- **建议**
  1. 把 `render_snapshot` 的 28 个键按键的来源分组到小函数/结构：`SessionPart`、`QuotaPart`、`BillingPart`、`AccountPart`、`ConnectionPart`、`SettingsPart`，各自带自己的 revision。
  2. `render_key` 改为对这些部分 revision 的组合（`statistics.revision`、`sessions_revision`、`accounts.revision`、`hooks.revision`、`requests.revision`、`settings_revision`），其中 `settings_revision` 只由"参与展示的键"计算，不整体序列化。
  3. 评估是否能删掉 host 侧 `same_snapshot`（若 core 的 revision 足够完备），或把它降级为调试断言。
- **风险**
  - 中：变更判定过松 → 界面不更新；过紧 → 采集期高频重渲染（`SAFETY_REFRESH_MS = 30s` 已有兜底）。
  - 缓解：保留 `changesOnly` 语义不变，先只做"分组"，revision 计算改法单独一个 PR；用现有 `snapshot` 相关测试 + demo 模式目视验证 HUD 刷新。
- **验收标准**
  - `render_snapshot` 单函数不超过约 150 行，各 key 由具名函数产出。
  - 仅修改一个不参与展示的设置键（例如内部 flag）时，`changesOnly` 返回 `{"unchanged": true}`（新增测试）。
  - HUD/托盘/设置页在 demo 模式下刷新行为与改造前一致。

## 4. P1 · `host` 的 `Backend` 粗锁拆分（R6）

- **文件**：[host/src/lib.rs#L32-L42](file:///workspace/agent-hud-open-a18k2svh/src/crates/host/src/lib.rs#L32-L42)（`Backend`）、[#L517-L601](file:///workspace/agent-hud-open-a18k2svh/src/crates/host/src/lib.rs#L517-L601)（`native_request`）、[#L635-L648](file:///workspace/agent-hud-open-a18k2svh/src/crates/host/src/lib.rs#L635-L648)（`cached_snapshot`）。
- **问题**：`Runtime`（含采集）与"当前快照缓存"在一把 `Mutex` 里；采集线程持锁期间 `cached_snapshot`、扩展 `query`/`snapshot` 全部排队。首轮索引（每 2s 一轮、扫描全量日志）时最明显。
- **建议**
  1. 把快照缓存拆成独立 `RwLock<Arc<Value>>`（或 `arc_swap`），`cached_snapshot` 与扩展 `snapshot()` 只读它，不再进 `Backend` 锁。
  2. `Backend` 只保留 `Runtime` 与一次性初始化状态；明确锁序为 `Runtime → Presentation → 快照缓存`，并写成模块注释。
  3. `native_request` 中"只读查询"（`statistics`/`sessions`/`session_detail`/`usage_buckets`，已由 `Runtime::local_query` 支持）评估是否可走单独的只读连接/独立 `Mutex`，避免与采集串行。
- **风险**
  - 中：多发一把锁 → 死锁风险；快照发布与投影（`Presentation::project_snapshot`）必须仍在发布路径上原子完成，否则 HUD 会出现旧布局。
  - 缓解：先只拆"读快照"，写路径不动；用 `coordinator.rs` 的发布点为唯一写入口，锁序写进注释并由 code review 检查。
- **验收标准**
  - `cached_snapshot` 在采集进行中（`indexing.pending > 0`）的 P99 延迟不再随采集时长线性增长（手工验证：对 `~/.claude/projects` 造 1 GB 日志）。
  - 无新增 `Mutex` 嵌套超过 2 层；`cargo clippy -- -D warnings` 通过。
  - HUD 布局切换、设置页保存、扩展回调三条路径功能回归正常。

## 5. P1 · TS 协议与 Rust JSON 的契约测试（R5）

- **文件**：[packages/protocol/src/index.ts](file:///workspace/agent-hud-open-a18k2svh/src/packages/protocol/src/index.ts)（958 行手写）、[core/src/snapshot.rs#L204-L253](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/snapshot.rs#L204-L253)、[packages/protocol/capabilities.json](file:///workspace/agent-hud-open-a18k2svh/src/packages/protocol/capabilities.json)、现有夹具目录 `src/fixtures/parity/contracts`。
- **问题**：Rust 用 `json!` 直接产快照，TS 手写类型，二者无任何自动校验；字段改名只在运行期表现为 `undefined`。
- **建议**
  1. 在 `core` 侧加一个被 `#[test]` 覆盖的"快照形状导出"：把 demo 快照写入 `src/fixtures/contracts/snapshot.json`（`--demo` 已有确定性数据源，`src/crates/core/src/demo/`）。
  2. 新增 `src/tooling/check-protocol.mjs`：读取该 JSON，与 `protocol/index.ts` 的类型清单（可要求每个 interface 附带 `export const SHAPE = {...} as const` 清单，或用 `zod` 只在测试期校验）比对键名与可空性；接入 `pnpm run check`。
  3. 对 `sessions`/`session_detail`/`statistics` 三个查询响应重复同样做法（这三个是 MCP 与前端的主要契约）。
- **风险**
  - 低-中：会立刻暴露一批现存漂移（`undefined` 字段），需要一轮修类型而非修行为。
  - 缓解：先"只报告不阻断"（warning 模式）跑一周，再提升为 CI 阻断。
- **验收标准**
  - `pnpm run check:protocol` 存在且进入 CI。
  - 故意在 Rust 快照里改一个键名，CI 失败并指名字段。
  - TS 侧不新增运行时依赖（校验只在测试/CI 期）。

## 6. P1 · DeepSeek 计费特判移出账本（R2）

- **文件**：[core/src/database/metering.rs#L620-L651](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/database/metering.rs#L620-L651)（`account_cost` 的 `if source != "deepseek"`）、[core/src/pricing/mod.rs](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/pricing/mod.rs)、[core/src/pricing/regions.rs](file:///workspace/agent-hud-open-a18k2svh/src/crates/core/src/pricing/regions.rs)。
- **问题**：双币/双区域是"定价 + 账户"的知识，却由账本模块按 source 名硬编码；第二个双币供应商必须改账本。
- **建议**：把"该 source 是否有区域价差"表达为 `pricing` 的声明（例如价格目录里 `regions: ["international","china"]`，或 `Agent` 描述符上一个 `billing_regions: &'static [Region]`），`account_cost` 改为"若该 source 有区域价目则返回两列，否则 None"。
- **风险**：低-中：金额展示（`billing`/`accounts`）对 DeepSeek 的现有读数必须逐位一致；`pricing/catalog.json` 是数据文件，改结构要迁移。
- **缓解**：先加一个测试把当前 DeepSeek 双币结果固化为快照，再改实现，保证数值不变。
- **验收标准**
  - `metering.rs` 中不再出现 `"deepseek"` 字面量（`client-literals.json` 该文件计数下降）。
  - DeepSeek 双币金额与改造前逐分一致（快照测试）。
  - 新增一个"假想双币供应商"的单元测试，无需改账本即可产出两列金额。

---

## 第二批（记录，暂不排期）

| # | 事项 | 文件 | 说明 |
| --- | --- | --- | --- |
| 7 | 统一传输错误码（R7） | `engine/main.rs`、`host/lib.rs`、`apps/mcp/src/index.ts`、`runtime/lib.rs` | 引入 `ErrorCode`（`unavailable`/`invalid_argument`/`not_supported`/`io`），三种帧格式共用；同时把错误文案改为"码 + 参数"，与第 2 项批二合并推进 |
| 8 | 拆 god 文件（R3/R6 的伴随项） | `core/src/database/metering.rs`(2481)、`platform/src/accounts/mod.rs`(1508)、`hud/src/presentation/rules.rs`(1352)、`core/src/ingestion.rs`(1329)、`host/src/lib.rs`(1071) | 纯机械拆分，每个文件一个 PR，不改行为；`metering.rs` 可按 event/bucket/mark/query 四段拆 |
| 9 | 目录/命名错位（R8） | `core/src/presentation/`（只有 `tests.rs`）、`session_breakdown.rs` vs `session_usage.rs` | 把 `tests.rs` 挪到 `presentation_tests.rs` 或 `presentation/` 与 `mod.rs` 合并；`session_breakdown` 改名 `session_rows`（它做的是取数+缓存） |
| 10 | i18n 覆盖守门（R9） | 新增 `src/tooling/check-i18n.mjs` | 扫描 `l10n::text("中","英")` 与 TS `say(language, zh, en)`，要求两侧都非空、非纯 ASCII 占位；接入 `pnpm run check` |
| 11 | `hud` 对 `core` 依赖收窄（R11） | `hud/src/presentation/rules.rs#L11`、`tools.rs#L852` | 把 `projects` 判断改为由调用方传入已注册项目列表；`system_chinese()` 改为 `Language` 参数（依赖第 2 项） |
| 12 | `agents` 文件访问收口（R10） | `agents/src/claude/transcript.rs`、`claude/jobs.rs`、`grok/cache.rs`、`transcript/kept_names.rs` | 为解析器提供最小 `Files` 接口（`read`、`list`），由 `core` 传入；收益是 Windows 长路径/UNC 只处理一次。风险较高（触及 5 个客户端解析器），放第三批 |
| 13 | 文档对齐（R12） | `README.md`、`README.zh-CN.md`、`docs/session-data.md` | 18 vs 22 个描述符的口径说明；Linux 无授权存储 → 手机分享不可用；`sessions` 查询参数与 `docs/session-data.md` 已一致，无需改 |

## 排序理由（为什么是这个顺序）

1. **R1 最优先**：它是"18 → 更多 Agent"这条产品主线的直接成本项，且改动局限在两个 crate、有脚本可量化（客户端字面量计数下降），失败可回滚。
2. **R4 次之但要分批**：它是并发正确性问题，越晚改点位越多（现在 304 处）；但一次性改完风险过高，所以拆成"渲染期传参 → 结构化文案 → 删全局 API"三步，每步可独立验收。
3. **R3/R6 是性能与可演化性**：快照拆分和锁拆分互相独立，但都影响发布路径，放在 P0 之后、契约测试之前，避免"契约测试先固化一个即将变形的结构"。
4. **R5 契约测试**紧随快照稳定之后落地，才能长期防漂移。
5. **R2 小而独立**，可与任意一项并行，适合作为新人的第一个 PR。
