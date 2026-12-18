/* A typed stand-in for the message ledger while the local engine is not
 * running (browser preview only). It uses exactly the fields the `messages`
 * page promises — full body, recipients with their own states — so the adapter
 * can swap the source without touching the page. A running app never shows
 * these rows as if they were real. */
import type { AgentMessage } from "./types";

const iso = (at: number) => new Date(at).toISOString();
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** Eight messages across six threads: a held handoff, a request awaiting a
 * reply, an unverified note, a channel broadcast, an expired request and a
 * rejected one. */
export function messageFixture(now = Date.now()): AgentMessage[] {
  return [
    {
      id: "m_1734500000_12",
      threadId: "m_1734500000_12",
      kind: "handoff",
      from: { agent: "claude", session: "9f2c4a", verified: true },
      to: [
        {
          kind: "agent",
          value: "codex",
          agent: "codex",
          session: null,
          state: "held",
        },
      ],
      state: "held",
      subject: "交接：支付回调重构",
      text: "我已改完 `core/src/messages` 的写入路径，下一步是 MCP 工具接线。\n\n请接着做 `host/src/tools.rs` 的分派，并保持 `caller()` 是唯一身份来源。",
      artifacts: [
        { kind: "session", value: "claude/9f2c4a", note: "原始上下文" },
        {
          kind: "file",
          value: "src/crates/core/src/messages/store.rs",
        },
        { kind: "commit", value: "a1b2c3d4" },
      ],
      constraints: ["不要改 usage 记账", "不要新增 cfg(target_os)"],
      createdAt: iso(now - 12 * minute),
      expiresAt: iso(now + 7 * day),
      replyBy: iso(now + 4 * hour),
      actions: [],
    },
    {
      id: "m_1734496000_41",
      threadId: "m_1734496000_41",
      kind: "request",
      from: { agent: "codex", session: "th_7a1", verified: true },
      to: [
        {
          kind: "session",
          value: "9f2c4a",
          agent: "claude",
          session: "9f2c4a",
          state: "delivered",
        },
      ],
      state: "delivered",
      subject: "确认 API 契约：threadId 是否等于首条消息 id",
      text: "`hud_message_reply` 返回的 `threadId` 是否始终等于首条消息 id？如果回复里允许分叉，我需要按 `replyTo` 递归取线程。",
      artifacts: [
        { kind: "file", value: "src/apps/mcp/src/index.ts" },
        { kind: "url", value: "https://example.invalid/api/messages" },
      ],
      createdAt: iso(now - 35 * minute),
      expiresAt: iso(now + 25 * minute),
      replyBy: iso(now + 41 * minute),
      actions: ["claim", "ack"],
    },
    {
      id: "m_1734488000_08",
      threadId: "m_1734488000_08",
      kind: "note",
      from: { agent: "cursor", session: null, verified: false },
      to: [
        {
          kind: "user",
          value: "user",
          agent: null,
          session: null,
          state: "delivered",
        },
      ],
      state: "delivered",
      subject: "已更新 Messages 页的空状态",
      text: "把没有选中线程时的说明改成双语，并补了 `aria-live`。没有改布局 schema。",
      artifacts: [{ kind: "file", value: "src/packages/app/src/Messages.tsx" }],
      createdAt: iso(now - 2 * hour),
      expiresAt: iso(now + day),
      actions: [],
    },
    {
      id: "m_1734488500_09",
      threadId: "m_1734488000_08",
      replyTo: "m_1734488000_08",
      kind: "reply",
      from: { agent: "user", session: null, verified: true },
      to: [
        {
          kind: "agent",
          value: "cursor",
          agent: "cursor",
          session: null,
          state: "read",
        },
      ],
      state: "read",
      subject: "已更新 Messages 页的空状态",
      text: "收到，预览里我看过了，先保持只读。",
      createdAt: iso(now - 110 * minute),
      actions: [],
    },
    {
      id: "m_1734470000_03",
      threadId: "m_1734470000_03",
      kind: "broadcast",
      from: { agent: "claude", session: "9f2c4a", verified: true },
      to: [
        {
          kind: "channel",
          value: "repo-agent-hud",
          agent: null,
          session: null,
          state: "read",
        },
      ],
      state: "read",
      subject: "今晚 22:00 冻结 main",
      text: "冻结前只接受修复，不再合入新功能。消息通道的前端改动请在冻结前自测完。",
      artifacts: [],
      createdAt: iso(now - 6 * hour),
      expiresAt: iso(now + hour),
      actions: [],
    },
    {
      id: "m_1734471200_04",
      threadId: "m_1734470000_03",
      replyTo: "m_1734470000_03",
      kind: "reply",
      from: { agent: "codex", session: "th_7a1", verified: true },
      to: [
        {
          kind: "channel",
          value: "repo-agent-hud",
          agent: null,
          session: null,
          state: "read",
        },
      ],
      state: "read",
      subject: "今晚 22:00 冻结 main",
      text: "收到。我这边没有待合入的分支。",
      createdAt: iso(now - 5 * hour - 40 * minute),
      actions: [],
    },
    {
      id: "m_1734460000_05",
      threadId: "m_1734460000_05",
      kind: "request",
      from: { agent: "deepseek", session: "ds_31b", verified: true },
      to: [
        {
          kind: "agent",
          value: "qwen",
          agent: "qwen",
          session: null,
          state: "expired",
        },
      ],
      state: "expired",
      subject: "是否复用同一个 ingest 连接？",
      text: "想确认消息表是否必须和 transcript 共用 `ingestion.sqlite` 的那一个连接。",
      createdAt: iso(now - 3 * hour),
      expiresAt: iso(now - 2 * hour),
      replyBy: iso(now - 2 * hour),
      actions: [],
    },
    {
      id: "m_1734380000_01",
      threadId: "m_1734380000_01",
      kind: "handoff",
      from: { agent: "copilot", session: null, verified: false },
      to: [
        {
          kind: "agent",
          value: "claude",
          agent: "claude",
          session: null,
          state: "rejected",
        },
      ],
      state: "rejected",
      subject: "把整个 transcript 发给你",
      text: "附上完整 transcript，方便你直接继续。",
      createdAt: iso(now - day),
      actions: [],
    },
  ];
}
