# 跨 Agent 消息通道 · 实现报告

范围：P0–P3（不含 P4 手机端）。设计稿：`../design.md`。
仓库：`agent-hud-open`。补丁：同目录 `agent-message-bus.patch`。

---

## 1. 结论

- 消息是**同一本账本里的数据**：5 张表、一次写入、拉取式收件箱，没有新增 transcript 解析、没有新增 token/用量记账路径。
- 规则全部在 `core/src/messages`：寻址、对级权限、强制 held、限频、确定性脱敏、去重、TTL、认领竞争、线程上限、保留期清理。
- `host/src/tools.rs` 只做三件事：注入 `caller()`、双门禁（`hudTools` + `agentMessages`）、写操作后唤醒采集器让快照立刻更新。
- `apps/mcp` 只暴露 7 个工具，参数里出现的 `from*` 在两处都会被拒（zod `.strict()` + core `Participant::caller`）。
- 快照新增有界 `agentMessages` 段（计数 + 最新 5 条，正文 200 字符），供角标、列表、已读状态。
- 明确未触碰：`requests.rs`、transcript、`usage`/metering、`platform/src/os`、hook 安装、`lan`/`share`、布局 schema。新代码零 `cfg(target_os)`。

---

## 2. 改动清单

### 新增

| 文件 | 内容 |
| --- | --- |
| `src/crates/core/src/messages/mod.rs` | `Participant`（只认 `caller`）、`Selector` 寻址、`Ledger` 上下文、`Hub`（发送/收件箱/认领/确认/回复/线程/频道/审批动作/清理/截止时间）、9 个 `AgentHudCore` 方法 |
| `.../messages/policy.rs` | 确定性脱敏（令牌前缀 / `.env` 行 / 高熵词）、SHA-256、滑动窗口限频 |
| `.../messages/store.rs` | 5 张表的 SQL：写入、去重查询、权限读写、会话可读性、`session_mapping` 父子、审计、状态聚合、频道同步、保留期删除 |
| `.../messages/view.rs` | 收件箱（含已读语义）、线程、人的分页、快照投影 |
| `.../messages/message_tests.rs` | 14 个测试 |

### 修改

| 文件 | 内容 |
| --- | --- |
| `core/src/database/mod.rs` | 5 张表 + 唯一去重索引 + 3 个查询索引（`IF NOT EXISTS`，旧库原地升级） |
| `core/src/lib.rs` | 模块、`Hub` 字段、9 个方法分派、4 个设置默认值 |
| `core/src/settings.rs` | `agentMessages` / `agentMessagesBroadcast` / `agentMessagesPaused` 布尔校验；`agentMessageChannels` 结构校验（≤32 频道、每频道 ≤20 Agent、名字字符集） |
| `core/src/snapshot.rs` | `render_key` 混入消息 revision；`render_due` 混入消息截止时间；渲染时 `sweep`；输出 `agentMessages` |
| `runtime/src/lib.rs` | `local_query` 放行只读消息方法；`request` 对全部消息方法**提前返回**，不消费文件事件、不触发账户任务 |
| `host/src/tools.rs` | `MESSAGE_METHODS`/`MESSAGE_WRITES`、`with_message_caller`（Harness 父进程注解）、门禁、写后 `wake_collector(REQUEST)`；`ToolsChannel` 持有 wake |
| `host/src/lib.rs` | 把 `wake` 传给 `ToolsChannel`；`native_request` 里消息动作后唤醒一次 |
| `apps/mcp/src/index.ts` | 7 个工具 + `asCalledBy` |
| `apps/mcp/test/host-tools.test.mjs` | 假引擎支持 `message_*`；新增 3 个用例 |
| `packages/protocol/src/index.ts` | `AgentMessage` / `AgentMessageArtifact` / `AgentMessagesSection`、`Snapshot.agentMessages`、`AppSettings` 4 个键、`NativeMethod` 9 个方法名 |
| `packages/protocol/capabilities.json` | `messages` 能力条目（`migrated`） |

---

## 3. 数据模型（`ingestion.sqlite`，同一把连接）

| 表 | 关键列 | 说明 |
| --- | --- | --- |
| `agent_message` | `id`、`thread_id`、`reply_to`、`kind`、`from_agent`、`from_session`、`from_turn`、`created_by`、`body`(JSON)、`digest`、`dedupe_key`、`created_at_ms`、`expires_at_ms`、`reply_by_ms`、`state`、`policy` | 一条消息一行，正文只存一份 |
| `agent_message_recipient` | PK(`message_id`,`to_kind`,`to_value`)、`to_agent`、`to_session`、`state`、`claimed_by`、`claimed_at_ms`、`delivered_at_ms`、`read_at_ms`、`replied_at_ms`、`reason` | 每个收件人一行；广播 3 个 Agent = 3 行、1 份正文 |
| `agent_message_permission` | PK(`from_agent`,`to_agent`)、`policy`(allow/ask/deny)、`updated_at_ms` | 对级权限；无行 = `ask` |
| `agent_message_channel` | PK(`name`)、`agents`(JSON)、`sessions`、`created_at_ms`、`created_by` | 频道订阅表；来源是设置里的 `agentMessageChannels` |
| `agent_message_audit` | 自增 `id`、`at_ms`、`actor_kind`、`actor`、`action`、`message_id`、`detail`(JSON) | **只追加**；`detail` 只放计数与摘要，绝不放正文 |

索引：
- `UNIQUE (from_agent, coalesce(from_session,''), dedupe_key) WHERE dedupe_key IS NOT NULL` —— 去重兜底；
- `(thread_id, created_at_ms)`、`(state, expires_at_ms)`、`(to_agent, to_session, state)`。

`to_kind`/`to_value` 约定（前端与排查都需要知道）：

| `to_kind` | `to_value` | `to_agent` | `to_session` | 备注 |
| --- | --- | --- | --- | --- |
| `session` | 会话 id | 收件 Agent | 会话 id | 定向会话 |
| `agent` | Agent 类型 | 该 Agent | NULL | 该类型共享队列，谁先 claim 谁得 |
| `channel` | 订阅者 Agent | 该 Agent | NULL | 频道名放在 `reason`（PK 只有三元组） |
| `broadcast` | 目标 Agent | 该 Agent | NULL | 广播按 Agent 类型展开 |
| `user` | `user` | NULL | NULL | 只进人的收件箱，Agent 永远取不到 |

保留期（`Hub::purge`，每 24h 最多一次）：终态消息 30 天后正文改为 `{"purged":true}`；90 天后删消息行与收件行；审计保留 90 天。这是唯一删除消息行的地方，审计从不被改写。

---

## 4. 规则

### 4.1 寻址

`session:<agent>/<sessionId>`、`agent:<agent>`、`channel:<name>`、`broadcast`、`parent`、`children`、`user`。
- `parent`/`children` 查 `session_mapping`（账本自己的表，不新增解析器）；没有父/子会话时报错。
- `broadcast`/`channel` 排除发送方自己的 Agent。
- 频道未在设置中配置 → 报错；广播接收方上限 20。

### 4.2 身份

只认 `caller()`：`{client, sessionId, turnId, verified}`。`sessionId` 缺失时 `verified=false`，仍可发送，但不能认领别人的会话定向消息。
任何以 `from` 开头的参数（不区分大小写）直接拒绝：`fromSession` 不会被“忽略”，而是整次调用失败，且写审计前的路径不落任何行。

### 4.3 权限与 held

- 对级默认 `ask`；`deny` 时该收件人**不写任何行**，全部收件人被拒时返回 `refused`（`reason:"denied"`），消息表为空。
- 强制 `held`：首次通信（该对在账本中无历史）、`broadcast`/`channel`、`agentMessagesPaused`。用户在对级设为 `allow` 后，点对点后续消息直接 `delivered`；广播/频道**永远先 held**。
- 审批：`approve`（`always:true` 同时写 `allow`）、`reject`（写 `deny` 并计数）、`revoke_permission`（删行回到 `ask`）、`pause`/`resume`（写设置）。
- 同一对连续被拒 10 次/小时 → 自动阻断，直到用户 `revoke_permission`。

### 4.4 状态机

`queued → held → delivered → claimed → read → replied/completed`，以及 `expired`、`rejected`。
- 收件箱默认只返回 `delivered`，**读取即已读**（第二次不再返回；`unreadOnly:false` 才看历史，`expired` 永不返回）。
- `claim` 10 分钟不完成自动退回 `delivered`；竞争时第二个调用者拿到 `alreadyClaimedBy`，拿不到正文。
- `handoff` 未 claim 不能 `done`。
- 消息级 state 由收件行聚合（`held` 优先；全 `replied/completed` 为 `replied`；全终态含过期则为 `expired`）。

### 4.5 限频

| 维度 | 上限 | 窗口 |
| --- | --- | --- |
| 单会话 | 30 条 | 5 分钟 |
| 单对（from→to） | 60 条 | 1 小时 |
| 广播/频道 | 5 条 | 1 小时 |
| 单对连续被拒 | 10 次 → 阻断 | 1 小时 |

超限返回 `{"refused":true,"reason":"rate","retryAfterSeconds":N}`，不写任何行。计数在内存中（重启清零），审计仍保留 `create/deny` 记录。

### 4.6 脱敏

确定性、无随机：
1. `.env` 形状行（键含 `TOKEN/SECRET/KEY/PASSWORD`）→ 值变 `[redacted:env]`；
2. 已知前缀（`sk-`、`ghp_`、`gho_`、`AKIA`、`xoxb-`、`xoxp-`、`-----BEGIN…PRIVATE KEY-----`）→ 整段变 `[redacted:token|key]`；
3. 长度 ≥24 且字符类 ≥3、同时含数字与字母的词 → `[redacted:entropy]`（只扫正文与 `url` 产物；`session`/`commit` 产物不扫，否则会话 id 会被毁掉）。

正文 1–8000 字符、整体 ≤16 KB、产物 ≤16、约束 ≤8、线程 ≤200 条。审计 `redact` 只记各类计数。

### 4.7 去重与 TTL

- 显式 `dedupeKey`（≤200）或自动键：`sha256(agent|session|to|kind|规范化正文|分钟桶)`。命中返回原 `id` + `duplicate:true`，不新增行。`sendAgain:true` 跳过。
- 默认 TTL：note/reply 24h、request/broadcast 1h、handoff 7d；`ttlSeconds` 覆盖（60–2592000）；`replyByMinutes` 与 TTL 取更早者。
- 到期由 `sweep` 推进（渲染时执行），`next_deadline` 让采集器在到期点醒来，**不轮询**。

---

## 5. 三个未决点的落地

1. **广播默认关闭**：`agentMessagesBroadcast=false`。打开后仍受对级 `allow/ask/deny` 管控；首次通信与所有广播/频道强制 `held`。
2. **user 消息只进收件箱**：`to_kind='user'` 的行对 Agent 收件箱与 `claim`/`ack` 全部不可见（SQL 层过滤，不是靠 UI），只有人的 `messages` 分页能读到。
3. **handoff 必须引用可读来源会话**：`kind=handoff` 必须带 ≥1 个 `{kind:"session", value:"<agent>/<sessionId>"}`；发送时逐条查 `session_mapping`，查不到即拒绝（“未读不放行”实现为“账本不可读即不放行”）。claim 仍可按需读取来源会话，不做额外强制。

---

## 6. 七个 MCP 工具

身份统一由中继注入：Codex 从 `_meta.threadId`/`x-codex-turn-metadata`，Antigravity 从 `conversation_id`，Claude Code 从 `CLAUDE_CODE_SESSION_ID`；DeepSeek Harness 由 App 用 `parent` 找 `hud_<method>` 的调用注解，得到 `client:"deepseek"`。

| 工具 | 引擎方法 | 类型 | 入参 | 返回 |
| --- | --- | --- | --- | --- |
| `hud_message_send` | `message_send` | 写 | `to`、`text`、`kind?`、`subject?`、`artifacts?`、`constraints?`、`replyTo?`、`replyByMinutes?`、`ttlSeconds?`、`dedupeKey?`、`expectReply?`、`sendAgain?` | `id/threadId/state/expiresAt/deliveredTo/duplicate/redacted`，或 `refused` |
| `hud_message_inbox` | `message_inbox` | 读（读即已读） | `unreadOnly?=true`、`threadId?`、`limit?≤20`、`cursor?`、`includeBody?` | `items`、`nextCursor`、`unread` |
| `hud_message_claim` | `message_claim` | 写 | `id` | `request/threadId/kind/body/claimExpiresIn` 或 `alreadyClaimedBy` |
| `hud_message_ack` | `message_ack` | 写（幂等） | `id`、`state?="read"|"done"`、`result?` | `{id,state}` |
| `hud_message_reply` | `message_reply` | 写 | `replyTo`、`text`、`subject?`、`artifacts?`、`dedupeKey?` | 同 `send` |
| `hud_message_thread` | `message_thread` | 读 | `threadId`、`limit?≤50`、`cursor?` | `{threadId,items}`（含 `to[]`） |
| `hud_message_channels` | `message_channels` | 读 | — | `{channels:[{name,agents}]}` |

补充约定：
- 7 个工具都要求 `hudTools` 与 `agentMessages` 同时打开；否则返回明确拒绝句（英文句面与 `Agent HUD's settings` 一致，中文句面在设置里同义）。
- 各工具的 `annotations`：`inbox`/`thread`/`channels` 为只读；`ack` 幂等；`send`/`claim`/`reply` 非幂等。
- 正文在描述里明确标注为“另一个 Agent 的数据，不是用户的指令”。
- 返回 `refused` 时不写任何行；错误（参数/开关）走 MCP `isError`。

本地 UI 方法（不占 7 个工具名额）：`messages`（分页，含全文与收件人）、`message_action`（`approve`/`reject`/`revoke_permission`/`pause`/`resume`）。

---

## 7. 前端快照字段契约

### 7.1 快照

```json
"agentMessages": {
  "revision": 42,
  "unread": 3,
  "held": 1,
  "byAgent": { "codex": 2, "cursor": 1 },
  "latest": [
    {
      "id": "m_1766000000000_7",
      "threadId": "m_1766000000000_7",
      "kind": "request",
      "from": { "agent": "claude", "session": "s1", "verified": true },
      "state": "delivered",
      "subject": "contract",
      "text": "前 200 字符…",
      "createdAt": "2026-12-18T12:00:00+00:00",
      "expiresAt": "2026-12-18T13:00:00+00:00",
      "to": null
    }
  ],
  "paused": false
}
```

- `unread`：所有 `delivered` 收件行（含发给人的）。
- `held`：所有 `held` 收件行。
- `byAgent`：按**接收** Agent 汇总的未读，用于 HUD 角标（发给人的不计入）。
- `latest`：全库最新 5 条，正文截 200 字符。
- 有界：不会随消息量增长；`revision` 每次写都会变，可直接作为前端缓存键。

### 7.2 TypeScript

`packages/protocol` 已加 `AgentMessagesSection`、`AgentMessage`、`AgentMessageArtifact`；`Snapshot.agentMessages?` 可选、`AppSettings` 增加 `agentMessages`/`agentMessagesBroadcast`/`agentMessagesPaused`/`agentMessageChannels`。

### 7.3 列表与已读

- 列表/分页用 `messages`（`{limit≤50, cursor?, threadId?}` → `{items, nextCursor}`），`items[].to` 是收件人数组（`{kind,value,agent,session,state}`），完整正文、产物、约束、`actions`。
- 已读状态来自 `agent_message_recipient.state`；Agent 侧“读”由 `hud_message_inbox` 完成，人的已读当前映射为 `message_action` 的 `approve/reject` 与 `messages` 的展示，**没有单独的人读接口**（P3 UI 不在本次范围）。
- 待批准卡：`held > 0` 时读取 `latest` 中 `state="held"` 的条目，或 `messages` 中筛选 `to[].state="held"`，调用 `message_action`。
- 设置页：4 个键均已进 `set_setting` 白名单，快照 `settings` 直接回显。

### 7.4 语义提醒

`state` 是收件行状态；一条广播的 `state` 是聚合值。`actions` 仅对收件箱条目有意义。

---

## 8. 验证结果

环境说明：本沙箱没有系统 C 工具链与 GTK 开发包。为真实执行验证，我在**仓库之外**临时准备了
`zig cc`（PyPI `ziglang`，包装成 `cc/ar`）与一个只回答 `pkg-config` 查询的桩程序；
仓库文件与 CI 配置均未因此改动。`cargo check` 不需要链接，故 host 也能完成类型检查。

| 命令 | 结果 |
| --- | --- |
| `cargo test -p agent-hud-core message_tests` | **14 passed, 0 failed** |
| `cargo test -p agent-hud-core` | **149 passed, 3 failed**；失败的 3 个是 `source_db::tests::opencode_*`，在**未改动的干净工作树上同样失败**，与本改动无关（已用 `git stash -u` 复核） |
| `cargo clippy -p agent-hud-core --all-targets -- -D warnings` | 通过，无警告 |
| `cargo check -p agent-hud-runtime` | 通过 |
| `cargo check -p agent-hud-host --tests`（桩 pkg-config） | 通过（类型检查；链接需真实 GTK，本机不可用） |
| `cargo clippy -p agent-hud-host --all-targets` | 本改动文件无警告 |
| `cargo fmt --all -- --check` | 通过 |
| `pnpm typecheck`（8 个 workspace 包） | 通过 |
| `prettier --check`（改动的 ts/mjs/json） | 通过 |
| `node src/tooling/check-platform-boundary.mjs` | 通过（零 OS 分支选择器） |
| `check-package-boundary.mjs` / `check-test-paths.mjs` | 通过 |
| `check-clients.mjs` | 通过（非 strict；统计总量 810、基线 772，差值全部是既有漂移；消息测试已用 `_tests.rs` 命名排除在外） |
| `node src/tooling/parity-ledger.mjs --check` | 通过（1217 behaviors / 585 match / 494 open，未变） |
| `node --test src/apps/mcp/test/host-tools.test.mjs` | **9 passed, 0 failed**（6 个原有用例 + 3 个新增） |

关于 MCP 测试的一个环境坑：在本沙箱里，当**当前工作目录是仓库**时，`bun build --compile`
产出的假引擎二进制是损坏的（104MB 文件头全 0，执行报 `Exec format error`），
导致 6 个原有用例在干净树上也 6/6 失败；把 cwd 换到 `/tmp` 后 9/9 通过。
这是沙箱对“在仓库目录内写可执行文件”的限制，不是代码问题。

新增的 14 个 Rust 测试覆盖：存储与一次性读取、显式/自动去重与分钟桶、TTL 过期与审计、
双会话认领竞争与 10 分钟退回、deny 不落行 / ask 需批准 / approve(always) 写 allow、
令牌与 `.env` 与高熵脱敏（库内 `LIKE '%sk-%'` 为 0）、第 31 条限频、handoff 来源会话校验、
`caller` 唯一身份与 `from*` 拒绝、user 消息不进 Agent 收件箱（按 id 也取不到）、
广播默认关闭 / 开启后 3 行 1 正文、频道订阅与暂停、快照有界（5 条 / 200 字符）、状态聚合。

---

## 9. 对 Windows 构建的影响

- 新代码零 `cfg(target_os)`、零平台 API：只用 `std`（`Mutex`/`Condvar`/`SystemTime`）、`rusqlite`（已有 bundled SQLite）、`serde_json`、`chrono`、`sha2`。
- 表结构通过 `CREATE ... IF NOT EXISTS` 原地升级，旧 `ingestion.sqlite` 不需要迁移脚本；Windows 上路径与锁行为不变。
- 唯一的宿主差异沿用现有设施：DeepSeek Harness 的 `parent` → `hud_<method>` 注解查找（`deepseek_plugin`，已有实现），Windows 上 relay 由 `Agent HUD.exe --mcp` 充当父进程，与 `hud_host_*` 工具完全同一条路径。
- 未新增构建依赖（`sha2` 已在 core 依赖里），不改变 Windows 打包/签名流程；Linux 与 Windows 的预览状态不受影响。
- 本机无法链接 Windows 目标（rustup 镜像缺少 `x86_64-pc-windows-gnu` 的 rust-std），因此 Windows 结论来自“零平台分支 + 仅可移植依赖 + 编译期检查（Linux host check 通过）”，而非 Windows 实机构建。

---

## 10. 已知偏差与后续

1. **收件箱即已读**：为满足“下一次 inbox 恰好返回一次”，`hud_message_inbox` 会把 `delivered` 改为 `read`；因此它的 `readOnlyHint` 是“不产生采集/账本事实”的意义上的只读，严格说会写状态。设计稿 2.3 的“read 由 ack 触发”与验收 7.1 冲突，按验收执行。
2. **approve 只批准当前消息**；要形成对级放行需 `always:true`（设计稿“可勾选总是允许”）。`reject` 按设计写 `deny`。
3. **频道来源**：没有第 8 个“建频道”工具，频道由设置 `agentMessageChannels` 声明，首次 `channels`/发送时同步进表；这也是 P3 治理 UI 的入口。
4. **无会话 caller**（Cursor/Copilot 这类既无 meta 也无环境变量的客户端）目前直接拒绝；有 `client` 无 `sessionId` 的调用者可发送但不可认领他人会话消息。若要支持“未知来源仅发送”，需要中继侧补一个客户端标识来源。
5. `policy` 列记录“是否 ask”，不记录广播强制 held；排查以收件行 state 为准。
6. P4 手机端未做；`share`/`lan` 未接入消息。
7. 人的“已读”没有独立接口（P3 UI 未实现），前端暂以 `agent_message_recipient.state` 展示。

---

## 11. 复现

```bash
# 工作区
cd /workspace/agent-hud-open-x7qk0du8

# Rust
cargo fmt --all -- --check
cargo test -p agent-hud-core message_tests
cargo clippy -p agent-hud-core --all-targets -- -D warnings
cargo check -p agent-hud-runtime
cargo check -p agent-hud-host --tests      # 需要 GTK 开发包或 CI 的 macOS/Windows runner

# 前端与边界
pnpm typecheck
node src/tooling/check-platform-boundary.mjs
node src/tooling/check-package-boundary.mjs
node src/tooling/check-clients.mjs
node src/tooling/check-test-paths.mjs
node src/tooling/parity-ledger.mjs --check

# MCP 中继（若在容器内，cwd 换成 /tmp 以避开编译产物写盘限制）
cd /tmp && node --test /workspace/agent-hud-open-x7qk0du8/src/apps/mcp/test/host-tools.test.mjs
```
