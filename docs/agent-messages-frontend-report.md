# 跨 Agent 消息通道 · 前端完整对接报告

## 1. 结论

消息中心已按最新 Rust 契约接完整，不再有禁用的人侧动作：

- 查询使用 `messages { limit, after, threadId?, heldOnly?, unreadOnly? }`，读取 `{ items, nextCursor, counts, permissions }`；分页参数为 `after`。
- 人侧 `send`、`reply`、`read`/`ack`、`read_all`、`revoke_permission` 全部走真实 `message_action`；批准/拒绝/暂停/恢复保持不变。
- HUD held 卡不再读取 `latest` 的正文，只显示发送方、收件人、收件人数与类型；正文只在 `messages?heldOnly` 的审批页读取。
- 设置页接入 `agentMessages`、`agentMessagesBroadcast`、`agentMessagesPaused`、`agentMessageChannels`，并按 `hudTools` 做权限前置。
- 协议类型由 Rust patch 提供；本交付 patch **不包含 `packages/protocol`**，避免重复添加类型。

## 2. 真实载荷（Playwright 抓取）

| 操作 | 实际发送 |
| --- | --- |
| 发送 | `{"action":"send","to":"agent:codex","text":"Sent as the person.","kind":"note","subject":"From UI"}` |
| 回复 | `{"action":"reply","messageId":"m2","text":"Person reply.","subject":"Review the contract"}` |
| 已读 | `{"action":"read","messageId":"m2"}` |
| 全部已读 | `{"action":"read_all"}` |
| 撤销 always-allow | `{"action":"revoke_permission","fromAgent":"claude","toAgent":"codex"}` |
| 批准 | `{"action":"approve","messageId":"m1"}` |
| 暂停 | `{"action":"pause"}` |

状态变化已验证：发送后新线程出现；回复后线程内出现 user 回复；已读后 `userUnread` 下降；`read_all` 后角标消失；撤销后 allow 列表减少；批准后 `held` 归零。

## 3. 前端改动

- **数据层** [use-messages.ts](file:///workspace/agent-hud-open-m41l4wuk/src/packages/app/src/lib/use-messages.ts)
  - `after` 分页（收件箱与线程详情各自维护 cursor）。
  - 服务端筛选：`heldOnly` / `unreadOnly`；搜索仍为本地过滤。
  - 使用响应中的 `counts` 与 `permissions`；预览 fixture 本地计算 counts。
  - 人侧动作统一经过 `message_action`；`{refused:true,message}` 与原样错误都会显示为明确错误。
  - 写成功后刷新页面数据并请求 `refresh`，让快照角标同步。
- **消息页** [Messages.tsx](file:///workspace/agent-hud-open-m41l4wuk/src/packages/app/src/Messages.tsx)
  - 新消息表单：`agent:` / `session:` 收件人、类型、主题、正文。
  - 线程内回复：默认回原发送方，可按消息切换回复对象。
  - 单条已读、全部已读、批准/拒绝、暂停、撤销 always-allow。
  - 计数直接使用后端 `total` / `userUnread` / `held`。
- **HUD** [HeldMessagesCard.tsx](file:///workspace/agent-hud-open-m41l4wuk/src/packages/hud/src/messages/HeldMessagesCard.tsx)
  - 只显示 `from → to`、`+N` 与 kind，不读取 `subject/text`。
  - 批准/拒绝使用 `{action, messageId}`。
  - 快照 tab 角标改用 `agentMessages.userUnread`。
- **设置页** [AgentMessagesSettings.tsx](file:///workspace/agent-hud-open-m41l4wuk/src/packages/app/src/settings/AgentMessagesSettings.tsx)
  - 四个设置键；频道可增删、按逗号/空格拆分智能体并保存。
  - `hudTools` 未开时总开关禁用并给出提示；总开关未开时广播、暂停、频道编辑禁用。

## 4. 验证

- `pnpm run test:ts`：**106 passed / 0 failed**
- `pnpm run typecheck`：8 个 workspace 全通过
- `pnpm run build`：通过
- `check:platform`、`check:packages`、`check:test-paths`、Prettier、`git diff --check`：通过
- Playwright：
  - send / reply / read / read_all / revoke / approve / pause 载荷与状态变化均通过。
  - 设置页 `set_setting` 实际载荷：
    - `{"key":"agentMessagesBroadcast","value":true}`
    - `{"key":"agentMessageChannels","value":{"repo":["claude","codex","cursor"]}}`
  - `hudTools=false` 时广播开关不可点击，权限前置生效。

## 5. 仍需后端/产品确认

1. 人侧 `send` 当前只支持 `agent:` / `session:`；如果产品希望人侧直接发频道/广播，需要后端放开目标类型。
2. `message_action` 的 `read` / `read_all` / `revoke_permission` 返回体当前前端不使用；如需显示“清除了几条”可以约定返回字段。
3. `permissions[]` 只用于 always-allow 列表；若要展示每对策略的更新时间或来源，UI 目前只显示 pair。
4. HUD held 卡按要求不显示正文；如果希望卡片内预览，需要后端提供受控的摘要字段，而不是复用 `text/subject`。
5. 浏览器预览的 HUD 面板会触发既有 `invoke` 报错（非本功能引入）；桌面端不受影响。

## 6. 产物

- Patch：`docs/agent-messages-frontend.patch`（不含 protocol）
- 截图：
  - `docs/screenshots/agent-messages-dark.png`
  - `docs/screenshots/agent-messages-light.png`
  - `docs/screenshots/agent-messages-en.png`
  - `docs/screenshots/agent-messages-settings.png`
  - `docs/screenshots/agent-messages-hud-held.png`
  - `docs/screenshots/agent-messages-hud-badge.png`
  - `docs/screenshots/agent-messages-live.png`（交互后状态）
- Vite：`http://127.0.0.1:1420/?window=statistics&tab=messages`

## 7. 未触碰

未修改 Rust、`platform/src/os`、布局 schema、requests/transcript/usage；未修改此前约定的四处遗留问题。
