# 跨 Agent 消息通道 · 前端界面交付报告

## 1. 摘要

在 `agent-hud-open` 中完成「跨 Agent 消息通道」的前端界面：HUD 角标与未读数、消息线程列表与详情、发送/回复、held 消息的批准与拒绝（allow / ask / deny）、频道管理、空/暂停/关闭状态。

- Rust 侧未改动；只把共享目录 `impl/agent-message-bus.patch` 中的 **protocol 契约**（`AgentMessage`、`AgentMessagesSection`、`NativeMethod`、capabilities）合入前端工作区，避免出现第二套数据定义。
- 数据读取严格走两条既有路径：
  - 快照 `agentMessages{revision, unread, held, byAgent, latest, paused}`：只用于角标、未读/待批计数与暂停状态；
  - `messages` native method：线程列表与线程详情（`limit` / `cursor` / `threadId`）。
- 写操作只走 `message_send` 与 `message_action`；开关与频道声明走 `set_setting`。没有新增 IPC、没有新增 SQL、没有 OS 分支。

## 2. 交付物路径

工作区：

```text
/workspace/agent-hud-open-rwiv9prt
```

共享目录：

```text
/trae/shared/agv2_6fac69e43abebc9b7ae3b40bda186c447b55dcf2/agent-message-bus/ui
```

包含：

- `agent-message-bus-ui.patch`：本次前端 + protocol 契约的完整 patch（17 个文件）；
- `report.md`：本报告；
- `screenshots/`：10 张关键状态截图。

包内副本：

- `/workspace/agent-hud-open-rwiv9prt/docs/agent-message-bus/report.md`
- `/workspace/agent-hud-open-rwiv9prt/docs/agent-message-bus/agent-message-bus-ui.patch`
- `/workspace/agent-hud-open-rwiv9prt/docs/agent-message-bus/screenshots/`

## 3. 界面结构

### 3.1 入口

- 设置侧栏新增 **Messages / 消息**（`src/packages/app/src/App.tsx`），位于 Display 与 Agents 之间，使用现有 `Inbox` 图标和消息色 `#5e5ce6`。
- 侧栏行尾显示未读角标（`sidebar-count`），超过 99 显示 `99+`；选中态使用半透明白底，保持现有侧栏的观感。
- 页面复用 `Page / Section / ToggleRow / Segments / Pill / Notice`（`SettingsPrimitives`），未引入新的卡片体系。
- `SettingsPanes.tsx` 增加 `page === "messages"` 分支；宽版设置列复用 `is-wide`，与 Agents 页同宽。

### 3.2 HUD

- `HUDMarkStrip`：每个 mark 右上角增加蓝色未读角标，数字 1–9、`9+`；无未读不渲染。`aria-label` 同时带上未读条数。
- 角标按 **artwork key** 聚合，Codex 与 ChatGPT 共用一个 OpenAI mark 时只显示一个合并计数（`HUDScene` 中先按 `vendorKey` 汇总 `byAgent`）。
- `HoverPanel`：
  - `agentMessages.held > 0` 时，在面板顶部显示「N 条消息等你批准 / N messages waiting for you」入口，点击打开 Settings → Messages；
  - 面板底部新增 Messages 图标按钮，未读 > 0 时带 `9+` 计数；
  - 两者都复用现有的 `openSettingsPage` 服务，不新增 HUD 数据通道。

### 3.3 消息页

左侧线程列表 + 右侧线程详情：

- 线程按 `threadId` 聚合，最新会话在前；列表显示发送者 BotMark、时间、主题/预览、收件人、状态与条数。
- 过滤：全部 / 未读 / 待批；支持 `nextCursor` 加载更早消息。
- 详情按时间正序显示消息卡片：主题、正文、artifacts（文件 / 提交 / URL / 会话跳转）、constraints、收件人逐项状态、过期时间。
- 头部有「下次询问 / Ask next time」入口，调用 `message_action revoke_permission`，把当前收件对恢复为 `ask`。

### 3.4 发送与回复

- 「新消息」弹窗（`ComposeDialog`）：
  - 收件人来自 enabled agents 与设置中声明的频道；广播开关打开时才提供 `broadcast`；
  - 类型：note / request / handoff；频道与广播固定为 broadcast；
  - 主题（120 字符）+ 正文（8000 字符）；发送中、拒绝原因、脱敏提示均可见。
- 回复：线程底部常驻回复框，默认回复最后一条可回复消息；`message_send` 使用 `kind:"reply"` + `replyTo`。
- 身份：桌面窗口以 `caller: {client:"user", sessionId:"user"}` 调用 `message_send`。这是同一条 `message_send` 路径，不是第二套写入路径。
- 人自己发出的消息若因首次通信/广播/暂停进入 held：
  - 未暂停时，UI 立即用 `message_action approve` 放行（「我自己发出的消息不应再等我批准」）；
  - 暂停时保持 held，明确提示「已发送，正在等你批准」，由用户决定。

### 3.5 held 的 allow / ask / deny

每条 held 消息卡片内：

- **允许一次 / Allow once**：`message_action approve`（不放宽策略）；
- **始终允许 / Always allow**：`message_action approve` + `always:true`（记录 `allow`）；
- **拒绝 / Deny**：`message_action reject`（记录 `deny`，被拒收件人显示拒绝态）；
- 被拒绝的收件对显示 **恢复为询问 / Restore to ask**：`message_action revoke_permission`（恢复 `ask`）；
- 已送达线程的头部提供 **下次询问**，用于把 `allow` 恢复为 `ask`。

按钮在请求期间由同一个 `busy` 状态禁用；动作成功后重新拉取 `messages` 与当前线程。

### 3.6 频道

- 「频道 / Channels」页签列出设置中声明的频道、订阅者头像与名称、订阅人数。
- 支持新增频道：名称校验 `[A-Za-z0-9._-]{1,64}`、至少一个订阅者；写回 `agentMessageChannels`。
- 支持删除频道（写回设置；账本中历史频道不会继续出现在治理列表里）。
- 每个频道有「发消息」，直接以 `channel:<name>` 打开发送弹窗；广播关闭时按钮禁用并显示原因。
- `message_channels` 的返回值会与设置声明求交集，防止账本里的归档频道混入可编辑列表。

### 3.7 空 / 暂停 / 关闭

- **未开启**：保留开关卡片，正文替换为虚线空态与说明；不请求 `messages`。
- **空列表**：列表与详情分别展示空态，详情提供「新消息」按钮。
- **暂停**：顶部 `Notice` 显示「消息已暂停。所有新消息都会先等你决定。」并提供「恢复」按钮；Section 状态显示 `已暂停` 胶囊。
- **筛选为空**：区分「没有等待你批准的消息」「没有未读消息」「还没有消息」。

## 4. 改动文件

新增：

- `src/packages/app/src/messages/MessagesPane.tsx`：页面状态、拉取、动作、空/暂停/关闭态；
- `src/packages/app/src/messages/ThreadView.tsx`：线程详情、消息卡片、artifacts、held 操作、回复框；
- `src/packages/app/src/messages/ComposeDialog.tsx`：新消息弹窗；
- `src/packages/app/src/messages/ChannelsPane.tsx`：频道列表/新增/删除/发消息；
- `src/packages/app/src/messages/message-model.ts`：线程聚合、过滤、收件人摘要、目标选项等纯函数；
- `src/packages/app/src/messages/labels.ts`：kind/state/收件人文案；
- `src/packages/app/src/messages/messages.css`：消息页布局与状态样式；
- `src/packages/app/test/messages.test.ts`：6 个纯函数测试。

修改：

- `src/packages/app/src/App.tsx`：Messages 导航、侧栏未读、宽版、页面分派；
- `src/packages/app/src/SettingsPanes.tsx`：Messages 页分支；
- `src/packages/app/src/styles.css`：引入 `messages.css`；
- `src/packages/app/src/settings/settings.css`：侧栏未读角标；
- `src/packages/hud/src/scene/HUDMarkStrip.tsx`：mark 未读角标与 aria-label；
- `src/packages/hud/src/HUDScene.tsx`：按 artwork key 汇总 `byAgent` 后传入；
- `src/packages/hud/src/HoverPanel.tsx`：held 入口、底部 Messages 按钮与未读计数；
- `src/packages/protocol/src/index.ts`、`capabilities.json`：来自 Rust 实现 patch 的契约，不另行定义。

## 5. 人机工程与设计语言

- 只使用现有 CSS 变量、圆角、字号与间距；新增颜色只有未读蓝 `#0a84ff` 与 held 琥珀色，均与 HUD 现有语义一致。
- BotMark / HUDArtwork 继续承担 agent 识别；消息卡片、频道订阅者、列表行都复用真实 mark，不新建头像体系。
- 交互沿用现有按钮尺寸与 `Segments`；没有引入新组件库。
- Windows 兼容：全部为 React + CSS，无 `cfg`、无 `navigator.platform` 分支、无 macOS 专属调用；窄窗口下列表与详情改为上下布局。

## 6. 验证

在 `/workspace/agent-hud-open-rwiv9prt` 执行：

| 命令 | 结果 |
| --- | --- |
| `pnpm typecheck` | 8 个 workspace 全部 `Done` |
| `pnpm test:ts` | 106 tests / 106 pass / 0 fail（含本次 6 个） |
| `pnpm build` | `@agent-hud/desktop` Vite 构建成功，`@agent-hud/mcp` tsc 成功 |
| `node src/tooling/check-package-boundary.mjs` | 8 packages import by name |
| `node src/tooling/check-test-paths.mjs` | Test paths hold on every OS |
| `node src/tooling/check-clients.mjs` | 通过 |
| `prettier --check`（改动文件） | 全部符合格式 |

页面验证方式：用真实的 `MessagesPane / ThreadView / ComposeDialog / ChannelsPane / HUDScene / HoverPanel` 组件，配 mock snapshot 与 mock `action` 在 Vite 中渲染，再用 Playwright 驱动并截图。临时 preview 入口与脚本已删除，不在 patch 中。

### 截图

| 状态 | 截图 |
| --- | --- |
| held 线程与 allow/deny | ![held](screenshots/messages-held.png) |
| 普通线程、artifacts、constraints、回复 | ![thread](screenshots/messages-thread.png) |
| held 筛选 | ![held filter](screenshots/messages-held-filter.png) |
| 空列表 | ![empty](screenshots/messages-empty.png) |
| 暂停 | ![paused](screenshots/messages-paused.png) |
| 未开启 | ![off](screenshots/messages-off.png) |
| 频道列表与新增 | ![channels](screenshots/messages-channels.png) |
| 新消息弹窗 | ![compose](screenshots/messages-compose.png) |
| HUD mark 未读角标 | ![hud marks](screenshots/hud-unread.png) |
| HUD 面板 held 入口与 Messages 按钮 | ![hud panel](screenshots/hud-held-review.png) |

## 7. 应用方式

```bash
cd /workspace/agent-hud-open-rwiv9prt
git apply /trae/shared/agv2_6fac69e43abebc9b7ae3b40bda186c447b55dcf2/agent-message-bus/ui/agent-message-bus-ui.patch
```

如果 Rust 实现 patch 尚未合入，需要先合入 `impl/agent-message-bus.patch`（本 patch 只包含其 protocol 契约部分）。

## 8. 已知边界与后续

1. **人的发送身份**：Rust 的 `message_send` 以 `caller.client` 作为发送者，没有单独的人发接口。UI 使用 `client:"user"`，并在未暂停时自动 `approve` 自己的人发消息；账本 `created_by` 仍按 Rust 现有实现记录。若后续有 `message_send_as_user`，可去掉自动 approve。
2. **频道名不在收件行里**：Rust 的 `to` 对频道只投影订阅者 agent，频道名在 `reason` 中，前端不可见；因此线程收件摘要显示「频道 · <订阅者>」，不伪装成 `#频道名`。
3. **归档频道**：`message_channels` 会返回账本中历史频道；治理列表只保留设置中声明的频道，避免删不掉的归档项。
4. **未读读回**：没有单独的人读接口；列表中的「未读」来自消息状态与快照计数，不额外写已读。批准/拒绝会正常推进状态。
5. **端到端**：本环境未运行 Tauri/Rust；验证覆盖 typecheck、TS 测试、Vite 生产构建与浏览器渲染。Windows 未做实机手测，但代码无 OS 分支。
6. **快照 `latest` 正文 200 字**：列表与详情均走 `messages` 完整正文，不使用 `latest` 正文，避免第二套数据路径；若 `messages` 失败，页面显示错误而不是退回裁剪文本。
