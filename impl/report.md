# 跨 Agent 消息通道 · 实现报告（评审修复版）

范围：**P0–P2 后端 + 治理读接口**。P3 界面未做（本轮按指示不改前端）；P2 的 Flight 动画只给契约、未实现；P4 手机端未做。
设计稿：`../design.md`；评审：`../review/review.md`。补丁：同目录 `agent-message-bus.patch`（相对基线 `8c87ca8`，17 个文件，5174 行）。

---

## 1. 本次修复对照

### P0-1 held 正文防泄露（已修）

| 路径 | 修法 |
| --- | --- |
| `hud_message_inbox`（含 `unreadOnly:false`） | 查询只放行 `delivered/claimed/read/replied/completed`；`held` 只回一个计数 `held` 和一句 `notice`，**无正文、无 subject**（`view.rs` inbox） |
| `hud_message_thread` | 每条消息按收件人过滤：自己发的，或“已交给自己且可读”的才出现；`held` 与发给人的消息整条不出现（`view.rs` `THREAD_ITEM`） |
| `snapshot.agentMessages.latest` | `held` 消息保留一条“有这条、发给谁”的记录，但 `text`/`subject` 恒为 `null`；发给人的消息不进 `latest`；`agentMessages=false` 时整段归零 |
| 审批人路径 | 人的 `messages`（原生方法，不在工具通道里）带 `heldOnly:true` 返回全文，供批准卡使用 |
| 测试 | `a_held_body_is_not_handed_to_its_recipient_until_approved` 覆盖三条路径 + 批准后可见；`the_snapshot_section_is_empty_while_messages_are_off` 覆盖开关 |

### P0-2 启用闭环（已修）

- **设置开关（后端侧已就绪，界面留给前端）**：`agentMessages` 键默认 `false`，已进 `set_setting` 白名单并在快照 `settings` 回显，所以前端加一个开关即可生效；它应要求“允许智能体调整 HUD”先打开，因为两者走同一条本地通道。按本轮指示**没有改 `packages/app`**，开关控件由前端按 §4.1 接入。
- **MCP 关闭提示**：`agentMessages=false` 时 7 个工具返回明确句子（中英），指向“设置 → 智能体工具 → Agent 消息”；`hudTools=false` 仍是“Local tools are disabled”。
- **审批契约**：见 §4.3（`messages?heldOnly` + `message_action approve/reject`）。
- **skill 用法**：`platform/src/hud_tools/customize-agent-hud.md` 新增“Messages between agents”一节：回合开始查收件箱、`held` 不可读、`from*` 被拒、claim 与 ack、限频拒绝不要重试、脱敏提示。
- **capabilities**：`messages` 由 `migrated` 改为 `planned`，`detail` 写明“后端已就绪、批准队列/消息页/策略编辑/Flight 尚缺”；入口仍是 `hud_capabilities`（不在 MCP 工具里）。
- **P2 Flight**：属前端 + 宿主动画层，未实现，契约见 §4.6。

### P1（已修）

| 编号 | 修法 |
| --- | --- |
| P1-3 人的未读不减 | `message_action` 新增 `read`/`ack`（单条）与 `read_all`，**只改 `to_kind='user'` 的行**；快照新增 `userUnread`；页面新增 `unreadOnly` 过滤与 `counts.userUnread` |
| P1-4 聚合混合终态 | `aggregate` 重写：任何活跃收件行优先（held/queued/claimed/delivered/read），全部终态时 `expired` 优先，其次全拒、全完成、已回复；清正文改为“**没有活跃收件行**”判定，不再依赖聚合值 |
| P1-5 线程越权 | 见 P0-1 的 `THREAD_ITEM`；测试 `a_thread_shows_only_messages_the_caller_sent_or_received` 构造了“同线程里发给人和发给第三方”的两条，验证都读不到 |
| P1-6 事务 | `claim`/`ack`/`reply`/`action`（approve·reject·read·read_all·reply）的状态变更、聚合刷新、审计写入各自包进一个 `unchecked_transaction`；`claim` 另加 `state IN ('delivered','read')` 守卫并校验影响行数 |

顺带修掉的两处相邻问题：`claim` 的 `UPDATE` 有状态守卫（原 P2-12）；`held` 消息在 `latest` 里不再带 subject。

### 报告口径更正

| 原表述 | 更正 |
| --- | --- |
| “范围 P0–P3” | P0–P2 后端 + 治理读接口；P3 界面未做（按指示不改前端）；P2 Flight 未做；P4 未做 |
| `check-clients` “差值全是既有漂移” | 实际基线 807、旧补丁 810：多出的 3 个是分页参数名 `cursor` 被检查脚本当成客户端 id。参数已改名 `after`，现在**两侧都是 807，增量 0** |
| “连续被拒 10 次 → 阻断直到 revoke” | 阻断是 1 小时滑动窗口，**一小时后自动解除**；`revoke_permission` 只是提前清掉 deny |
| `capabilities` `migrated` | 改为 `planned` 并注明后端就绪、界面未完成 |

---

## 2. 本轮新增：人侧动作（后端）

`message_action`（原生方法，不经 MCP，Agent 无法自批）现在接受：

| action | 参数 | 行为 |
| --- | --- | --- |
| `send` | `to`（`agent:<id>` 或 `session:<agent>/<id>`）、`text`、`kind?`、`subject?`、`artifacts?`、`constraints?`、`dedupeKey?`、`ttlSeconds?` | 以 `from=user` 写入收件人账本收件箱，**直接 delivered**，无审批、无限频；审计 `actor=user, action=create` |
| `reply` | `messageId`、`text`、`subject?`、`artifacts?`、`constraints?` | 回给原消息的发送会话（有会话用 `session:`，否则 `agent:`），同线程、`kind=reply`、直接 delivered；同时把人的那条收件行标 `replied` |
| `read` / `ack` | `messageId` | 只把该消息的 `to_kind='user'` 行从 `delivered` 改 `read`，不动任何 Agent 行 |
| `read_all` | — | 同上，对全部人的未读；返回 `{"read":N}` |
| `approve` / `reject` | `messageId`、`always?` | 同前，`changed` 为本次移动的收件行数 |
| `revoke_permission` | `fromAgent`、`toAgent` | 同前 |
| `pause` / `resume` | — | 同前 |

约束不变：发给 `user` 的消息只进人的收件箱，不进任何 Agent 收件箱/线程/快照；人发给 Agent 的消息是“Agent 的收件箱数据”，仍不会被注入会话。

---

## 3. 规则回顾（不变的部分）

- 5 张表、唯一去重索引、TTL、保留期（30 天清正文 / 90 天删行与审计）不变。
- 寻址：`session:` / `agent:` / `channel:` / `broadcast` / `parent` / `children` / `user`；广播默认关闭，首次联系、广播/频道、暂停期间强制 held。
- 限频：会话 30/5 分钟、对 60/小时、广播/频道 5/小时；**人发送不计预算**。
- 脱敏：`.env` 行、已知令牌前缀、高熵词；正文 1–8000 字符、整体 ≤16 KB。
- 身份只认 `caller()`；`from*` 参数整次拒绝。

---

## 4. 前端最终契约

### 4.1 设置

`AppSettings` 新增（快照 `settings` 直接回显，`set_setting` 可写）：

```
agentMessages: boolean            // 总开关，默认 false
agentMessagesBroadcast: boolean   // 广播/频道，默认 false（P3 治理 UI 再做）
agentMessagesPaused: boolean      // 暂停，默认 false
agentMessageChannels: Record<string, string[]>  // 频道 → 订阅 Agent
```

### 4.2 快照 `agentMessages`

```json
"agentMessages": {
  "revision": 42,
  "unread": 3,          // 全部 delivered 收件行（含 Agent）
  "userUnread": 1,      // 其中发给人的，用于人的角标
  "held": 2,            // 待批准收件行
  "byAgent": {"codex": 2},
  "latest": [{
    "id": "m_…", "threadId": "m_…", "kind": "request",
    "from": {"agent": "claude", "session": "s1", "verified": true},
    "state": "held",
    "subject": null, "text": null,          // held 恒为 null；普通消息截 200 字
    "createdAt": "...", "expiresAt": "...",
    "to": [{"kind": "agent", "value": "codex", "agent": "codex", "session": null}],
    "toCount": 1
  }],
  "paused": false
}
```

- `latest` 最多 5 条，发给人的消息不出现；`held` 条目只有“有这条、发给谁”，没有正文。
- `to` 最多 3 条，`toCount` 是总数。
- `agentMessages=false` 时 `unread/userUnread/held/latest` 全为 0/空，`revision` 保留。

### 4.3 消息页（原生 `messages`）

参数：`limit`(1–50)、`after`（上一页 `nextCursor`）、`threadId?`、`heldOnly?`、`unreadOnly?`。

返回：

```json
{
  "items": [ /* AgentMessage：完整正文、artifacts、constraints、to[]（含 state）、actions */ ],
  "nextCursor": "1712…:m_…",
  "counts": { "held": 2, "unread": 3, "userUnread": 1, "total": 57 },
  "permissions": [{ "fromAgent": "claude", "toAgent": "codex", "policy": "allow", "updatedAt": "…" }]
}
```

- `counts` 与快照同源，不受 `limit` 影响；`heldOnly` 与 `unreadOnly` 可同时为 false。
- `permissions` 最多 200 条，供“总是允许”列表与撤销。

### 4.4 动作

`message_action` 的 action 与参数见 §2；`AgentMessageAction` 类型已加进 `packages/protocol`。

### 4.5 MCP 工具（Agent 侧，7 个）

| 工具 | 引擎方法 | 注解 | 关键参数 |
| --- | --- | --- | --- |
| `hud_message_send` | `message_send` | 写、非幂等 | `to/text/kind/subject/artifacts/constraints/replyTo/replyByMinutes/ttlSeconds/dedupeKey/expectReply/sendAgain` |
| `hud_message_inbox` | `message_inbox` | **非只读**（读取即消费）、非幂等 | `unreadOnly/threadId/limit/after/includeBody`；返回 `items/nextCursor/unread/held/notice` |
| `hud_message_claim` | `message_claim` | 写 | `id` |
| `hud_message_ack` | `message_ack` | 写、幂等 | `id/state(read|done)/result` |
| `hud_message_reply` | `message_reply` | 写 | `replyTo/text/subject/artifacts/dedupeKey` |
| `hud_message_thread` | `message_thread` | 只读 | `threadId/limit/after` |
| `hud_message_channels` | `message_channels` | 只读 | — |

### 4.6 Flight（未实现，契约）

送达时由宿主发一次既有 `hud:flight` 事件，`{lane, from, to, arrives}` 的 `from/to` 用 Agent 的 mark；`held` 不飞，批准（`message_action approve`）后再飞；同一 `threadId` 的连续消息复用同一 lane。前端 `FlightLayer.tsx` 无需新协议。

---

## 5. 改动清单

| 文件 | 内容 |
| --- | --- |
| `core/src/messages/mod.rs` | 人侧 `send`/`reply`/`read`/`ack`/`read_all`；`send` 拆出 `compose(person)`；事务化；聚合重写；清正文判据；`messages_section` 受开关约束 |
| `core/src/messages/view.rs` | inbox 只放行可读状态 + `held` 计数；thread 逐条过滤；page 的 `heldOnly`/`unreadOnly`；`counts`/`permissions`；`latest` 的 `to`/`toCount` 与 held 隐藏正文；`userUnread` |
| `core/src/messages/message_tests.rs` | 21 个测试（新增人侧发送/回复/已读、过滤与计数、held 三路径、聚合混合终态与保留期） |
| `core/src/messages/store.rs` / `policy.rs` | 未改语义（事务共用同一 `&Connection`） |
| `core/src/database/mod.rs`、`lib.rs`、`settings.rs`、`snapshot.rs` | 5 张表与索引、分派、设置键校验、快照段（上一版） |
| `runtime/src/lib.rs` | 消息方法提前返回，只读查询白名单 |
| `host/src/tools.rs`、`host/src/lib.rs` | caller 注入、双门禁、写后唤醒 |
| `apps/mcp/src/index.ts`、测试 | 7 个工具（`after`、held 语义、inbox 非只读注解），9 个用例 |
| `packages/protocol/src/index.ts`、`capabilities.json` | 类型与能力条目（`planned`） |
| `platform/src/hud_tools/customize-agent-hud.md` | 消息工具用法 |

未触碰：`requests.rs`、transcript、`usage`/metering、`platform/src/os`、hook 安装、`lan`/`share`、布局 schema。

---

## 6. 验证结果

环境：本沙箱无系统 C 工具链与 GTK 开发包；为真实执行，在**仓库外**准备了 `zig cc` 包装与只回答查询的桩 `pkg-config`（仓库与 CI 配置未改）。

| 命令 | 结果 |
| --- | --- |
| `cargo test -p agent-hud-core message_tests` | **21 passed / 0 failed** |
| `cargo test -p agent-hud-core` | **156 passed / 3 failed**；失败仍是 `source_db::opencode_*`，干净树同样失败（已 stash 复核），与本改动无关 |
| `cargo clippy -p agent-hud-core --all-targets -D warnings` | 通过，无警告 |
| `cargo check -p agent-hud-runtime` | 通过 |
| `cargo check -p agent-hud-host --tests`（桩 pkg-config） | 通过（类型检查；链接需真实 GTK） |
| `cargo fmt --all --check` | 通过 |
| `pnpm typecheck`（8 个包） | 通过（本轮未改前端，类型仍全绿） |
| `prettier --check`（改动的 ts/mjs/json） | 通过 |
| `node --test src/apps/mcp/test/host-tools.test.mjs` | **9 passed**（需 `cd /tmp` 运行：本沙箱在仓库目录内 `bun build --compile` 产物损坏，干净树同样 6/6 失败） |
| `check-platform-boundary` / `check-package-boundary` / `check-test-paths` | 通过 |
| `check-clients` | 807，与基线一致（增量 0） |
| `parity-ledger --check` | 1217 / 585 / 494，未变 |

新增测试覆盖：人侧 `send`（直接 delivered、审计 actor=user、`broadcast` 被拒）、人侧 `reply`（同线程、人的行变 replied、`userUnread` 归零）、`ack` 只清人的未读、`heldOnly`/`unreadOnly` 与 `counts` 在超过 50 条时与快照一致、`permissions` 列出与撤销、held 在三条路径均无正文、`agentMessages=false` 时快照归零、聚合 `expired+replied`、保留期清正文。

---

## 7. Windows

- 新代码零 `cfg(target_os)`、零平台 API（`Mutex`/`Condvar`/`rusqlite`/`sha2`/`chrono`），表结构 `IF NOT EXISTS`，旧库原地升级；人侧动作只写同一本 `ingestion.sqlite`。
- 本机无法链接 Windows 目标（镜像缺 `x86_64-pc-windows-gnu` rust-std），结论来自“零平台分支 + 可移植依赖 + Linux host 全量类型检查”。
- **Windows CI 建议**：在 `windows-latest` 上跑 `cargo test -p agent-hud-core message_tests`（纯内存 SQLite，无需 GPU/WebView2），再加 `cargo check -p agent-hud-host` 与 `pnpm test:mcp`；这样“零 `cfg`”由 CI 兑现，也覆盖 MCP 的 9 个用例。当前 `check:clients` 无需 `--strict`。

---

## 8. 已知偏差（写明，不阻塞）

1. **inbox 读取即消费**，因此注解改为 `readOnlyHint:false`；与设计 2.3“由 ack 触发 read”的差异是为满足验收 7.1“恰好一次”。
2. **held 是产品闸门，不是同用户敌手边界**：同用户的进程仍可直连本地 socket 调 `message_action` 或读库。
3. **人可以只发给一个 Agent 或一个会话**；广播/频道仍只属于 Agent（人侧 `send` 传 `broadcast` 会报错）。
4. **人发送不受限频**，但仍走脱敏、去重与 TTL（note/reply 24h、request 1h）。
5. **广播/频道开关与频道清单没有界面**，仍是设置 JSON（P3 治理 UI）；`revoke_permission` 已有读接口。
6. **Flight 未实现**，只有契约；P3 的消息页/审计视图也未做。
7. 重复发送命中时 `deliveredTo` 仍为 `[]`（P2-16 未处理）；`ack` 的 `result` 在被限频时仍会静默丢失（P2-10 未处理）。

---

## 9. 复现

```bash
cd /workspace/agent-hud-open-x7qk0du8
cargo fmt --all -- --check
cargo test -p agent-hud-core message_tests
cargo clippy -p agent-hud-core --all-targets -- -D warnings
cargo check -p agent-hud-host --tests     # 需 GTK 开发包或 CI 的 macOS/Windows runner
pnpm typecheck
node src/tooling/check-platform-boundary.mjs
node src/tooling/check-package-boundary.mjs
node src/tooling/check-test-paths.mjs
node src/tooling/check-clients.mjs
node src/tooling/parity-ledger.mjs --check
cd /tmp && node --test /workspace/agent-hud-open-x7qk0du8/src/apps/mcp/test/host-tools.test.mjs
```
