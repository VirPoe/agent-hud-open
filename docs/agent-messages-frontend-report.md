# 跨 Agent 消息通道 · 前端契约对齐报告

## 1. 结论

前端已按 Rust 实现报告第 6、7 节的真实契约对齐：

- 本地 UI 只调用 `messages`（分页）和 `message_action`（`approve` / `reject` / `pause` / `resume`）。
- 人侧发送、回复、已读回执没有本地方法，已改为**明确禁用**；不再调用 `message_send` / `message_reply` / `message_claim` / `message_ack`，也不在本地伪造消息或状态。
- `messages` 使用真实 `{ items, nextCursor }` 响应，条目按 `to[]` 读取收件人及其状态，正文可为 `null`（已清除）。
- 批准/拒绝使用真实载荷 `{ action, messageId, always? }`；暂停/恢复使用 `{ action: "pause" | "resume" }`。
- HUD 待批准卡同样改为 `messageId`，只保留批准/拒绝。

## 2. 对接点

| 能力 | 使用方式 |
| --- | --- |
| 收件箱 | `messages { limit: 50 }`，`nextCursor` 继续翻页 |
| 线程详情 | `messages { threadId, limit: 50 }`，`nextCursor` 在详情内继续翻页 |
| 待批准展示 | `to[].state === "held"`；快照 `latest` 没有 `to` 时回退到 `message.state` |
| 批准 | `message_action { action:"approve", messageId }`，勾选总是允许时附 `always: true` |
| 拒绝 | `message_action { action:"reject", messageId }` |
| 暂停/恢复 | `message_action { action:"pause" }` / `{ action:"resume" }` |
| 跳转来源会话 | 现有 `open_session` |
| 复制正文 | 浏览器剪贴板 |
| HUD 角标 | 快照 `agentMessages.byAgent` |
| HUD 计数 | 快照 `agentMessages.unread` / `held` / `paused` |

协议类型与本轮 Rust patch 的 `packages/protocol` 保持一致：`AgentMessage`、`AgentMessageRecipient`（`to[]`）、`AgentMessagesSection`、`AppSettings.agentMessages*`。协议改动**不包含在前端 patch 中**，由 Rust patch 提供，避免重复添加类型。

## 3. 页面行为

- 收件箱：全部 / 未读 / 待批准筛选、搜索、方向键切换、加载更早消息。
- 线程：完整正文、产物、约束、收件人状态、来源会话、复制；线程内可继续加载更早消息。
- 批准/拒绝：仅 `mode === "live"` 可用；成功后在重新读取 `messages` 的同时请求一次 `refresh`，让快照角标更新。
- 暂停开关：接真实 `message_action`；非 live 模式禁用。
- 预览模式（浏览器、无引擎）：使用与真实字段一致的 typed fixture，明确标注“预览数据”；批准/拒绝/暂停均禁用并说明需要本地引擎。
- 后端不可用/旧构建：降级为快照 `latest` 或显示“通道尚未就绪”，不抛错。
- 中英文、深浅色、键盘可达、`aria-live` 状态均保留。

## 4. 仍需后端补齐

1. **人侧回复**：设计稿要求“以 user 身份回复”。当前本地没有回复动作，Agent 侧 `message_reply` 的身份由 MCP `caller()` 注入，UI 不能调用。页面回复框已禁用。
   - 需要：`message_action { action:"reply", replyTo, text, subject? }`（由宿主编排 `from=user`），或明确的产品级“用户回复”本地方法。
2. **人侧已读/ack**：没有独立的本地读接口；`messages` 只展示收件行状态。批准 held 消息只会把收件行改为 `delivered`，不会清除未读。
   - 需要：`message_action { action:"ack", messageId }`，或 `messages` 支持“打开即已读”的明确语义。
3. **人侧发送**：`New message` 入口保留但禁用。若保留该入口，需要本地 `send` 动作或明确移除入口。
4. **可撤销的总是允许**：后端支持 `revoke_permission { fromAgent, toAgent }`，但快照/列表没有对级策略条目，前端无法列出可撤销项。
   - 需要：策略读取（例如快照 `messagePolicies` 或 `messages` 附带 pair policy）。
5. **HUD 卡收件人**：快照 `latest[].to` 为 `null`，HUD 卡只能显示“某个智能体”。若要在卡上显示真实收件人，需要在 `latest` 里带 `to`，或让 HUD 卡额外读一页 `messages`。
6. **筛选的服务端支持**：`messages` 没有 `unreadOnly` / `heldOnly`；当前筛选只覆盖已加载的分页。若待批准消息早于前 50 条，页面筛选可能为空，但快照 `held` 仍大于 0。
   - 需要：`messages` 支持 `held`/`unread` 过滤，或提供 `held` 专用查询。
7. **收件人级聚合**：快照 `unread` 是全量 delivered 收件行（含发给人的），页面筛选按已加载消息计算，两个数字语义不完全相同；如需严格一致，需要后端提供与筛选一致的计数。

## 5. 验证

- `pnpm run test:ts`：**106 passed / 0 failed**。
- `pnpm run typecheck`：8 个 workspace 全通过。
- `pnpm run build`：通过。
- `check:platform`、`check:packages`、`check:test-paths`、Prettier、`git diff --check`：通过。
- Playwright 真实载荷验证：
  - 单击批准实际发送 `{"action":"approve","messageId":"m_1"}`。
  - 单击暂停实际发送 `{"action":"pause"}`。
  - `Send reply` 与 `New message` 均为 disabled。
  - 无 page error。
- 截图已更新：深色、浅色、英文、HUD 角标。

## 6. 产物与运行

- Patch：`docs/agent-messages-frontend.patch`（前端 app/hud；协议由 Rust patch 提供）
- 截图：
  - `docs/screenshots/agent-messages-dark.png`
  - `docs/screenshots/agent-messages-light.png`
  - `docs/screenshots/agent-messages-en.png`
  - `docs/screenshots/agent-messages-hud-badge.png`
- Vite：`http://127.0.0.1:1420/?window=statistics&tab=messages`
  - 浏览器内显示预览 fixture；真实数据需要本机 engine。

## 7. 未触碰

未修改 Rust、`platform/src/os`、布局 schema、requests/transcript/usage；未修改约定的四处遗留问题（GeneralPane 保存、App.tsx 渲染期写 `chinesePages`、Statistics 模型筛选 `aria-label`、`appDraft` 的 `any`）。
