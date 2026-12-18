import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Check,
  CheckCheck,
  Clipboard,
  CornerDownLeft,
  FileCode2,
  GitCommitHorizontal,
  Hash,
  Inbox,
  MailOpen,
  MessageSquarePlus,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  TriangleAlert,
  User,
  X,
} from "lucide-react";
import { Badge } from "@agent-hud/ui/components/badge";
import { Button } from "@agent-hud/ui/components/button";
import { Input } from "@agent-hud/ui/components/input";
import { Switch } from "@agent-hud/ui/components/switch";
import { Tabs, TabsList, TabsTrigger } from "@agent-hud/ui/components/tabs";
import { HUDArtwork } from "@agent-hud/hud/HUDArtwork";
import { agentVendorName } from "@agent-hud/hud/model";
import { age, dateFormat, snapshotLanguage } from "@agent-hud/ui/format";
import { inlineMarkdown } from "@agent-hud/ui/text/inline-markdown";
import type {
  AgentMessage,
  AgentMessageArtifact,
  AgentMessageKind,
  AgentMessageParticipant,
  AgentMessageRecipient,
  AgentMessageState,
  NativeMethod,
  Snapshot,
} from "./lib/types";
import {
  artifactSession,
  messageActions,
  messagePreview,
  messageUnread,
  type MessageFilter,
  type MessageThread,
} from "./lib/messages";
import { useMessages, type MessagesMode } from "./lib/use-messages";
import { themeFor, type Theme } from "./sessions/SessionTheme";

interface MessagesProps {
  snapshot: Snapshot;
  /** The window's look, as App passes it to Statistics. */
  light: boolean;
  active?: boolean;
  action: (
    method: NativeMethod,
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
}

const kindNames: Record<AgentMessageKind, [string, string]> = {
  note: ["Note", "通知"],
  request: ["Request", "请求"],
  reply: ["Reply", "回复"],
  handoff: ["Handoff", "交接"],
  broadcast: ["Broadcast", "广播"],
};

const stateNames: Record<AgentMessageState, [string, string]> = {
  queued: ["Queued", "排队中"],
  held: ["Waiting for you", "待你批准"],
  delivered: ["Delivered", "已送达"],
  read: ["Read", "已读"],
  replied: ["Replied", "已回复"],
  claimed: ["Claimed", "已认领"],
  completed: ["Completed", "已完成"],
  expired: ["Expired", "已过期"],
  rejected: ["Rejected", "已拒绝"],
};

const policyNames: Record<string, [string, string]> = {
  allow: ["Allowed", "已允许"],
  ask: ["Ask first", "发送前询问"],
  auto: ["Automatic", "自动放行"],
  deny: ["Denied", "已拒绝"],
};

const modeNotices: Record<Exclude<MessagesMode, "live">, [string, string]> = {
  preview: [
    "Preview data — the local message channel is not running in this browser.",
    "预览数据 — 本地消息通道未在此浏览器中运行。",
  ],
  degraded: [
    "Showing the newest messages in the snapshot. The full inbox needs the local channel.",
    "仅显示快照里最近的消息；完整收件箱需要本地通道。",
  ],
  unavailable: [
    "The message channel is not available in this build yet.",
    "此版本尚未提供消息通道。",
  ],
};

const red = (theme: Theme) => (theme.light ? "#d70015" : "#ff453a");

function stateColor(theme: Theme, state: AgentMessageState) {
  switch (state) {
    case "held":
      return theme.warning;
    case "delivered":
    case "queued":
      return theme.action;
    case "replied":
    case "completed":
      return theme.accent;
    case "claimed":
      return theme.cache;
    case "expired":
      return theme.tertiary;
    case "rejected":
      return red(theme);
    default:
      return theme.secondary;
  }
}

function Chip({
  color,
  children,
  title,
}: {
  color: string;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span
      title={title}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 3,
        height: 17,
        padding: "0 6px",
        borderRadius: 5,
        color,
        background: `${color}1f`,
        fontSize: 10,
        fontWeight: 500,
        lineHeight: "17px",
        whiteSpace: "nowrap",
        flexShrink: 0,
      }}
    >
      {children}
    </span>
  );
}

function exactTime(at: string, zh: boolean) {
  const value = Date.parse(at);
  if (!Number.isFinite(value)) return "—";
  return dateFormat(zh ? "zh-CN" : "en-GB", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

function whenLabel(at: string, now: number, zh: boolean) {
  const value = Date.parse(at);
  if (!Number.isFinite(value)) return "—";
  return `${age((now - value) / 1000, zh ? "zh" : "en")} · ${exactTime(at, zh)}`;
}

function shortSession(id: string | null | undefined) {
  return id ? id.slice(0, 7) : null;
}

function artifactName(value: string) {
  return (
    value
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) || value
  );
}

/** One held message's approval controls, shared by the page and its card. */
export function HeldMessageActions({
  message,
  zh,
  theme,
  busy,
  onApprove,
  onReject,
}: {
  message: AgentMessage;
  zh: boolean;
  theme: Theme;
  busy: boolean;
  onApprove: (always: boolean) => void;
  onReject: () => void;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [always, setAlways] = useState(false);
  const from = agentLabel(message.from, zh);
  const to = recipientLabel(message.to, message.toSelector, zh);
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 7,
        padding: "9px 10px",
        borderRadius: 8,
        border: `1px solid ${theme.warning}55`,
        background: `${theme.warning}14`,
      }}
    >
      <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
        <ShieldAlert
          size={13}
          color={theme.warning}
          style={{ marginTop: 1, flexShrink: 0 }}
          aria-hidden="true"
        />
        <span style={{ fontSize: 11.5, lineHeight: 1.45, color: theme.text }}>
          {t(
            `Held by the ask policy. ${from} → ${to} waits for your approval before anyone receives it.`,
            `被“发送前询问”策略拦下：${from} → ${to}，批准后才会送达。`,
          )}
        </span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            fontSize: 11,
            color: theme.secondary,
            cursor: busy ? "default" : "pointer",
          }}
        >
          <input
            type="checkbox"
            checked={always}
            disabled={busy}
            onChange={(event) => setAlways(event.target.checked)}
            style={{ width: 12, height: 12, margin: 0 }}
          />
          {t(`Always allow ${from} → ${to}`, `总是允许 ${from} → ${to}`)}
        </label>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          disabled={busy}
          onClick={onReject}
          className="messages-action"
          style={compactButton(theme, "deny", busy)}
        >
          <X size={10} strokeWidth={2.6} aria-hidden="true" />
          {t("Reject", "拒绝")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onApprove(always)}
          className="messages-action"
          style={compactButton(theme, "allow", busy)}
        >
          <Check size={10} strokeWidth={2.6} aria-hidden="true" />
          {t("Approve", "批准")}
        </button>
      </div>
    </div>
  );
}

function compactButton(
  theme: Theme,
  tone: "allow" | "deny" | "plain",
  busy: boolean,
) {
  if (tone === "allow")
    return {
      display: "inline-flex",
      alignItems: "center",
      gap: 4,
      height: 22,
      padding: "0 9px",
      borderRadius: 6,
      border: 0,
      background: "#3ddc84",
      color: "#000",
      fontSize: 11,
      fontWeight: 500,
      cursor: busy ? "default" : "pointer",
      opacity: busy ? 0.6 : 1,
    } as CSSProperties;
  if (tone === "deny")
    return {
      display: "inline-flex",
      alignItems: "center",
      gap: 4,
      height: 22,
      padding: "0 9px",
      borderRadius: 6,
      border: `1px solid ${red(theme)}55`,
      background: `${red(theme)}14`,
      color: red(theme),
      fontSize: 11,
      fontWeight: 500,
      cursor: busy ? "default" : "pointer",
      opacity: busy ? 0.6 : 1,
    } as CSSProperties;
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: 22,
    padding: "0 8px",
    borderRadius: 6,
    border: `1px solid ${theme.border}`,
    background: "transparent",
    color: theme.secondary,
    fontSize: 11,
    fontWeight: 500,
    cursor: busy ? "default" : "pointer",
    opacity: busy ? 0.6 : 1,
  } as CSSProperties;
}

function agentLabel(participant: AgentMessageParticipant, zh: boolean) {
  if (participant.agent === "user") return zh ? "你" : "You";
  if (participant.agent === "system") return zh ? "系统" : "System";
  return agentVendorName(participant.agent);
}

function participantLine(participant: AgentMessageParticipant, zh: boolean) {
  const name = agentLabel(participant, zh);
  const session = shortSession(participant.session);
  return session ? `${name} · ${session}` : name;
}

function recipientLabel(
  recipient: AgentMessageRecipient | null | undefined,
  selector: string | null | undefined,
  zh: boolean,
) {
  const value =
    recipient ??
    (selector ? { kind: "agent" as const, value: selector } : null);
  if (!value) return zh ? "未知收件人" : "Unknown recipient";
  switch (value.kind) {
    case "user":
      return zh ? "你" : "You";
    case "broadcast":
      return zh ? "全部智能体" : "All agents";
    case "channel":
      return `#${value.value}`;
    case "session":
      return `${agentVendorName(value.agent ?? value.value.split("/")[0])} · ${shortSession(value.session ?? value.value) ?? ""}`;
    default:
      return zh
        ? `${agentVendorName(value.value)}（任一会话）`
        : `${agentVendorName(value.value)} (any session)`;
  }
}

export default function Messages({
  snapshot,
  light,
  action,
  active = true,
}: MessagesProps) {
  const zh = snapshotLanguage(snapshot) === "zh";
  const t = useCallback((en: string, cn: string) => (zh ? cn : en), [zh]);
  const theme = useMemo(() => themeFor(snapshot, light), [snapshot, light]);
  const now = Date.parse(snapshot.generatedAt) || Date.now();
  const [filter, setFilter] = useState<MessageFilter>("all");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [compose, setCompose] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [channelOn, setChannelOn] = useState(
    snapshot.settings.agentMessages !== false,
  );
  const listRef = useRef<HTMLUListElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const messages = useMessages({ snapshot, active, filter, search, action });
  const { selected, selectedId, visibleThreads } = messages;
  const readOnly = messages.mode === "unavailable";

  useEffect(() => {
    setChannelOn(snapshot.settings.agentMessages !== false);
  }, [snapshot.settings.agentMessages]);

  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(null), 4000);
    return () => clearTimeout(timer);
  }, [status]);

  useEffect(() => {
    setReplyTo(null);
    setReplyText("");
    setCompose(false);
  }, [selectedId]);

  const scrollToEnd = useCallback(() => {
    const element = threadRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, []);
  useEffect(() => {
    scrollToEnd();
  }, [selectedId, selected?.messages.length, scrollToEnd]);

  const copy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setStatus(t("Copied to the clipboard", "已复制到剪贴板"));
      } catch {
        setStatus(t("Couldn’t copy", "无法复制"));
      }
    },
    [t],
  );

  const openSession = useCallback(
    async (id: string) => {
      try {
        await action("open_session", { id });
        setStatus(t("Opened the source session", "已打开来源会话"));
      } catch {
        setStatus(t("Couldn’t open the session", "无法打开会话"));
      }
    },
    [action, t],
  );

  const target =
    replyTo ??
    selected?.messages.filter((message) => message.from.agent !== "user").at(-1)
      ?.id ??
    selected?.messages.at(-1)?.id ??
    null;
  const targetMessage = selected?.messages.find(
    (message) => message.id === target,
  );

  const sendReply = useCallback(async () => {
    if (!target || !replyText.trim()) return;
    const ok = await messages.reply(target, replyText.trim());
    if (ok) {
      setReplyText("");
      setReplyTo(null);
      setStatus(t("Reply sent", "回复已发送"));
      requestAnimationFrame(scrollToEnd);
    }
  }, [messages, replyText, scrollToEnd, t, target]);

  const toggleChannel = useCallback(
    async (next: boolean) => {
      setChannelOn(next);
      try {
        await action("set_setting", { key: "agentMessages", value: next });
        setStatus(
          next
            ? t("Message channel on", "消息通道已开启")
            : t("Message channel off", "消息通道已关闭"),
        );
      } catch {
        setChannelOn(!next);
      }
    },
    [action, t],
  );

  const moveFocus = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, id: string) => {
      const list = listRef.current;
      if (!list) return;
      const rows = Array.from(
        list.querySelectorAll<HTMLButtonElement>("[data-message-thread]"),
      );
      const index = rows.findIndex((row) => row.dataset.messageThread === id);
      let next: number | null = null;
      if (event.key === "ArrowDown")
        next = Math.min(rows.length - 1, index + 1);
      else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = rows.length - 1;
      if (next === null) return;
      event.preventDefault();
      rows[next]?.focus();
      const targetId = rows[next]?.dataset.messageThread;
      if (targetId) messages.select(targetId);
    },
    [messages],
  );

  const mode = messages.mode;
  const notice = mode === "live" ? null : modeNotices[mode];

  return (
    <section
      className="messages-native"
      aria-label={t("Agent messages", "智能体消息")}
      data-theme={light ? "light" : "dark"}
      style={{ background: theme.ground, color: theme.text }}
    >
      <header className="messages-head">
        <Tabs
          value={filter}
          onValueChange={(value) => setFilter(value as MessageFilter)}
          aria-label={t("Message filter", "消息筛选")}
        >
          <TabsList>
            <TabsTrigger value="all">
              {t("All", "全部")}
              {messages.threads.length > 0 && (
                <span className="messages-tab-count">
                  {messages.threads.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="unread">
              {t("Unread", "未读")}
              {messages.unread > 0 && (
                <span className="messages-tab-count">{messages.unread}</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="held">
              {t("Held", "待批准")}
              {messages.held > 0 && (
                <span className="messages-tab-count is-held">
                  {messages.held}
                </span>
              )}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="messages-search">
          <Search size={12} color={theme.secondary} aria-hidden="true" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("Search messages or agents", "搜索消息或智能体")}
            aria-label={t("Search messages", "搜索消息")}
            style={{
              border: 0,
              background: "transparent",
              boxShadow: "none",
              height: 24,
              padding: 0,
              fontSize: 11,
              color: theme.text,
            }}
          />
          {search && (
            <button
              type="button"
              className="messages-icon-button"
              aria-label={t("Clear search", "清空搜索")}
              onClick={() => setSearch("")}
              style={{ color: theme.secondary }}
            >
              <X size={11} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="messages-head-actions">
          <div className="messages-pause">
            {messages.paused ? (
              <Play size={11} aria-hidden="true" />
            ) : (
              <Pause size={11} aria-hidden="true" />
            )}
            <span>{t("Pause", "暂停")}</span>
            <Switch
              checked={messages.paused}
              disabled={
                readOnly ||
                messages.acting === "pause" ||
                messages.acting === "resume"
              }
              onCheckedChange={(checked) => void messages.setPaused(checked)}
              aria-label={t("Pause the message channel", "暂停消息通道")}
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            className="messages-new"
            onClick={() => {
              setCompose(true);
              setReplyTo(null);
            }}
          >
            <MessageSquarePlus size={12} aria-hidden="true" />
            {t("New message", "新消息")}
          </Button>
          <button
            type="button"
            className="messages-icon-button"
            aria-label={t("Refresh messages", "刷新消息")}
            title={t("Refresh", "刷新")}
            onClick={messages.refresh}
            style={{ color: theme.secondary }}
          >
            <RefreshCw
              size={13}
              className={messages.refreshing ? "messages-spin" : undefined}
              aria-hidden="true"
            />
          </button>
        </div>
      </header>

      <div className="messages-layout">
        <aside
          className="messages-sidebar"
          aria-label={t("Message threads", "消息线程")}
        >
          <div className="messages-sidebar-scroll">
            {messages.loading && !visibleThreads.length ? (
              <p className="messages-hint" role="status">
                {t("Reading messages…", "正在读取消息…")}
              </p>
            ) : visibleThreads.length === 0 ? (
              <div className="messages-empty-list">
                <Inbox size={18} color={theme.tertiary} aria-hidden="true" />
                <span>
                  {search || filter !== "all"
                    ? t("No matching messages", "没有匹配的消息")
                    : t("No messages yet", "还没有消息")}
                </span>
              </div>
            ) : (
              <ul ref={listRef} className="messages-thread-list">
                {visibleThreads.map((thread) => (
                  <li key={thread.id}>
                    <button
                      type="button"
                      data-message-thread={thread.id}
                      aria-current={
                        selectedId === thread.id ? "true" : undefined
                      }
                      onClick={() => messages.select(thread.id)}
                      onKeyDown={(event) => moveFocus(event, thread.id)}
                      className="messages-thread-row"
                      style={{
                        color: theme.text,
                        background:
                          selectedId === thread.id ? theme.selected : undefined,
                      }}
                    >
                      <span className="messages-avatar">
                        <HUDArtwork
                          source={
                            thread.from.agent === "user"
                              ? ""
                              : thread.from.agent
                          }
                          size={20}
                          light={light}
                        />
                        {thread.unread > 0 && (
                          <span
                            className="messages-unread-dot"
                            aria-hidden="true"
                            style={{ background: theme.action }}
                          />
                        )}
                      </span>
                      <span className="messages-row-main">
                        <span className="messages-row-title">
                          <strong>
                            {messagePreview(thread.subject, 70) ||
                              t("(no subject)", "（无主题）")}
                          </strong>
                          <time
                            dateTime={thread.updatedAt}
                            title={exactTime(thread.updatedAt, zh)}
                            style={{ color: theme.tertiary }}
                          >
                            {age(
                              (now - Date.parse(thread.updatedAt)) / 1000,
                              zh ? "zh" : "en",
                            )}
                          </time>
                        </span>
                        <span
                          className="messages-row-meta"
                          style={{ color: theme.secondary }}
                        >
                          <span className="messages-row-who">
                            {participantLine(thread.from, zh)}
                            <span aria-hidden="true"> → </span>
                            <span className="sr-only">
                              {t(" to ", " 发给 ")}
                            </span>
                            {recipientLabel(thread.to, null, zh)}
                          </span>
                        </span>
                        <span className="messages-row-tags">
                          <Chip color={theme.tertiary}>
                            {
                              kindNames[thread.messages[0]?.kind ?? "note"][
                                zh ? 1 : 0
                              ]
                            }
                          </Chip>
                          {thread.held > 0 && (
                            <Chip color={theme.warning}>
                              {t("Needs approval", "待批准")}
                            </Chip>
                          )}
                          {thread.unread > 1 && (
                            <Chip color={theme.action}>
                              {zh
                                ? `${thread.unread} 条未读`
                                : `${thread.unread} unread`}
                            </Chip>
                          )}
                          {thread.messages.some(
                            (message) => message.from.verified === false,
                          ) && (
                            <Chip
                              color={theme.warning}
                              title={t(
                                "This client sent no session identity",
                                "此客户端未自证会话身份",
                              )}
                            >
                              <TriangleAlert size={9} aria-hidden="true" />
                              {t("Unverified", "未自证")}
                            </Chip>
                          )}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="messages-sidebar-foot">
            {notice && (
              <p className="messages-mode" role="status">
                <Badge variant="outline" className="messages-mode-badge">
                  {mode === "preview"
                    ? t("Preview", "预览")
                    : mode === "degraded"
                      ? t("Partial", "部分")
                      : t("Unavailable", "不可用")}
                </Badge>
                <span title={messages.error ?? undefined}>{t(...notice)}</span>
              </p>
            )}
            {messages.error && mode === "live" && (
              <p className="messages-mode" role="alert">
                <span>{t("Couldn’t read messages.", "读取消息失败。")}</span>
                <Button variant="ghost" size="sm" onClick={messages.refresh}>
                  {t("Retry", "重试")}
                </Button>
              </p>
            )}
            {snapshot.settings.agentMessages !== undefined && (
              <label className="messages-channel-toggle">
                <span>
                  <strong>{t("Agent messages", "智能体消息")}</strong>
                  <span style={{ color: theme.secondary }}>
                    {channelOn
                      ? t(
                          "Other agents may message this HUD.",
                          "其他智能体可以给这个 HUD 发消息。",
                        )
                      : t(
                          "The channel is off; history stays readable.",
                          "通道已关闭，历史记录仍可查看。",
                        )}
                  </span>
                </span>
                <Switch
                  checked={channelOn}
                  onCheckedChange={(checked) => void toggleChannel(checked)}
                  aria-label={t("Agent message channel", "智能体消息通道")}
                />
              </label>
            )}
          </div>
        </aside>

        <div
          className="messages-detail"
          role="region"
          aria-label={t("Message detail", "消息详情")}
        >
          {compose ? (
            <Composer
              zh={zh}
              theme={theme}
              busy={messages.acting === "send"}
              error={messages.actionError}
              onCancel={() => {
                setCompose(false);
                messages.clearActionError();
              }}
              onSend={async (draft) => {
                const ok = await messages.send(draft);
                if (ok) {
                  setCompose(false);
                  setStatus(t("Message sent", "消息已发送"));
                }
              }}
            />
          ) : !selected ? (
            <div className="messages-empty-detail">
              <MailOpen size={26} color={theme.tertiary} aria-hidden="true" />
              <strong>
                {readOnly
                  ? t(
                      "The message channel is not available yet.",
                      "消息通道尚未就绪。",
                    )
                  : t("Pick a thread", "选择一个线程")}
              </strong>
              <span style={{ color: theme.secondary }}>
                {t(
                  "Messages from other agents wait here until you read or approve them.",
                  "其他智能体发来的消息会停在这里，等你阅读或批准。",
                )}
              </span>
              {!readOnly && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCompose(true)}
                >
                  {t("Write a message", "写一条消息")}
                </Button>
              )}
            </div>
          ) : (
            <ThreadView
              thread={selected}
              zh={zh}
              theme={theme}
              now={now}
              light={light}
              busy={messages.acting}
              detailLoading={messages.detailLoading}
              target={targetMessage ?? null}
              replyText={replyText}
              onReplyText={setReplyText}
              composerRef={composerRef}
              scrollRef={threadRef}
              onReplyTo={(id) => {
                setReplyTo(id);
                setReplyText("");
                requestAnimationFrame(() => composerRef.current?.focus());
              }}
              onCancelReplyTo={() => setReplyTo(null)}
              onCopy={copy}
              onOpenSession={openSession}
              onApprove={(id, always) => void messages.approve(id, always)}
              onReject={(id) => void messages.reject(id)}
              onAck={(id, state) => void messages.ack(id, state)}
              onClaim={(id) => void messages.claim(id)}
              onComplete={(id) => void messages.complete(id)}
              onSendReply={sendReply}
            />
          )}
          <div className="messages-status" role="status" aria-live="polite">
            {messages.actionError && (
              <span className="messages-status-error">
                {messages.actionError}
                <button
                  type="button"
                  className="messages-icon-button"
                  aria-label={t("Dismiss error", "忽略错误")}
                  onClick={messages.clearActionError}
                >
                  <X size={10} aria-hidden="true" />
                </button>
              </span>
            )}
            {!messages.actionError && status}
          </div>
        </div>
      </div>
    </section>
  );
}

function ThreadView({
  thread,
  zh,
  theme,
  now,
  light,
  busy,
  detailLoading,
  target,
  replyText,
  onReplyText,
  composerRef,
  scrollRef,
  onReplyTo,
  onCancelReplyTo,
  onCopy,
  onOpenSession,
  onApprove,
  onReject,
  onAck,
  onClaim,
  onComplete,
  onSendReply,
}: {
  thread: MessageThread;
  zh: boolean;
  theme: Theme;
  now: number;
  light: boolean;
  busy: string | null;
  detailLoading: boolean;
  target: AgentMessage | null;
  replyText: string;
  onReplyText: (value: string) => void;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  onReplyTo: (id: string) => void;
  onCancelReplyTo: () => void;
  onCopy: (text: string) => void;
  onOpenSession: (id: string) => void;
  onApprove: (id: string, always: boolean) => void;
  onReject: (id: string) => void;
  onAck: (id: string, state: "read" | "done") => void;
  onClaim: (id: string) => void;
  onComplete: (id: string) => void;
  onSendReply: () => void;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const first = thread.messages[0];
  const last = thread.messages.at(-1);
  const policyMessage =
    [...thread.messages]
      .reverse()
      .find((message) => message.from.agent !== "user") ?? first;
  const replyTarget = target ?? last ?? null;
  const canReply = Boolean(
    replyTarget &&
    replyTarget.state !== "expired" &&
    replyTarget.state !== "rejected",
  );
  const replyBy = replyTarget?.replyBy
    ? exactTime(replyTarget.replyBy, zh)
    : null;
  const expires = last?.expiresAt ? exactTime(last.expiresAt, zh) : null;
  const unread = thread.messages.filter(
    (message) => messageUnread(message) && message.state !== "held",
  );

  return (
    <>
      <div
        className="messages-thread-head"
        style={{ borderBottom: `1px solid ${theme.divider}` }}
      >
        <div className="messages-thread-title-row">
          <div style={{ minWidth: 0 }}>
            <div className="messages-thread-tags">
              <Chip color={theme.tertiary}>
                {kindNames[first?.kind ?? "note"][zh ? 1 : 0]}
              </Chip>
              <Chip color={stateColor(theme, thread.state)}>
                {stateNames[thread.state][zh ? 1 : 0]}
              </Chip>
              {policyMessage?.policy && (
                <Chip
                  color={
                    policyMessage.policy === "deny"
                      ? red(theme)
                      : theme.secondary
                  }
                >
                  {t("Policy", "策略")}:{" "}
                  {policyNames[policyMessage.policy]?.[zh ? 1 : 0] ??
                    policyMessage.policy}
                </Chip>
              )}
            </div>
            <h2 id="message-thread-heading">
              {messagePreview(thread.subject, 160) ||
                t("(no subject)", "（无主题）")}
            </h2>
            <p
              className="messages-thread-meta"
              style={{ color: theme.secondary }}
            >
              <span>{participantLine(thread.from, zh)}</span>
              <span aria-hidden="true"> → </span>
              <span className="sr-only">{t(" to ", " 发给 ")}</span>
              <span>{recipientLabel(thread.to, first?.toSelector, zh)}</span>
              <span aria-hidden="true"> · </span>
              <span>{whenLabel(thread.updatedAt, now, zh)}</span>
              {replyBy && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span style={{ color: theme.warning }}>
                    {t("reply ", "回复 ")}
                    {replyBy}
                  </span>
                </>
              )}
              {expires && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>
                    {t("expires ", "过期 ")}
                    {expires}
                  </span>
                </>
              )}
            </p>
          </div>
          <div className="messages-thread-tools">
            {unread.length > 1 && (
              <Button
                variant="outline"
                size="sm"
                disabled={Boolean(busy)}
                onClick={() => {
                  for (const message of unread) onAck(message.id, "read");
                }}
              >
                <CheckCheck size={11} aria-hidden="true" />
                {t("Mark all read", "全部标为已读")}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={!last}
              onClick={() => {
                const message = replyTarget ?? last;
                if (message) onCopy(message.text);
              }}
            >
              <Clipboard size={11} aria-hidden="true" />
              {t("Copy", "复制")}
            </Button>
            {first?.from.session && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onOpenSession(first.from.session!)}
              >
                {t("Open session", "打开会话")}
              </Button>
            )}
          </div>
        </div>
        {detailLoading && (
          <p className="messages-hint" role="status">
            {t("Reading the thread…", "正在读取线程…")}
          </p>
        )}
      </div>

      <div
        className="messages-thread-scroll"
        ref={scrollRef}
        aria-labelledby="message-thread-heading"
      >
        {thread.messages.length === 0 && (
          <p className="messages-hint">
            {t("This thread has no messages yet.", "这个线程还没有消息。")}
          </p>
        )}
        {thread.messages.map((message) => (
          <MessageBubble
            key={message.id}
            message={message}
            zh={zh}
            theme={theme}
            now={now}
            light={light}
            busy={Boolean(busy)}
            isReplyTarget={message.id === replyTarget?.id}
            onReplyTo={onReplyTo}
            onCopy={onCopy}
            onOpenSession={onOpenSession}
            onApprove={onApprove}
            onReject={onReject}
            onAck={onAck}
            onClaim={onClaim}
            onComplete={onComplete}
          />
        ))}
      </div>

      <div
        className="messages-composer"
        style={{ borderTop: `1px solid ${theme.divider}` }}
      >
        {replyTarget && (
          <div className="messages-reply-to" style={{ color: theme.secondary }}>
            <CornerDownLeft size={11} aria-hidden="true" />
            <span>
              {t("Reply to ", "回复 ")}
              <strong style={{ color: theme.text }}>
                {participantLine(replyTarget.from, zh)}
              </strong>
            </span>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              className="messages-icon-button"
              aria-label={t("Clear reply target", "清除回复对象")}
              onClick={onCancelReplyTo}
              style={{ color: theme.secondary }}
            >
              <X size={10} aria-hidden="true" />
            </button>
          </div>
        )}
        <textarea
          ref={composerRef}
          value={replyText}
          disabled={!canReply || busy === "reply"}
          onChange={(event) => onReplyText(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              onSendReply();
            } else if (event.key === "Escape") {
              event.preventDefault();
              onReplyText("");
            }
          }}
          aria-label={t("Reply as yourself", "以你的身份回复")}
          placeholder={
            canReply
              ? t("Reply as yourself. ⌘↵ sends.", "以你的身份回复，⌘↵ 发送。")
              : t("This thread is closed.", "这个线程已关闭。")
          }
          style={{
            border: `1px solid ${theme.border}`,
            background: theme.light ? "#fff" : "#1c1c1e",
            color: theme.text,
          }}
        />
        <div className="messages-composer-actions">
          <span style={{ color: theme.tertiary }}>
            {t(
              "A reply goes to the whole thread; it never enters another agent’s transcript.",
              "回复只进入本线程，不会写入其他智能体的 transcript。",
            )}
          </span>
          <Button
            size="sm"
            disabled={!canReply || !replyText.trim() || busy === "reply"}
            onClick={onSendReply}
          >
            {t("Send reply", "发送回复")}
          </Button>
        </div>
      </div>
    </>
  );
}

function MessageBubble({
  message,
  zh,
  theme,
  now,
  light,
  busy,
  isReplyTarget,
  onReplyTo,
  onCopy,
  onOpenSession,
  onApprove,
  onReject,
  onAck,
  onClaim,
  onComplete,
}: {
  message: AgentMessage;
  zh: boolean;
  theme: Theme;
  now: number;
  light: boolean;
  busy: boolean;
  isReplyTarget: boolean;
  onReplyTo: (id: string) => void;
  onCopy: (text: string) => void;
  onOpenSession: (id: string) => void;
  onApprove: (id: string, always: boolean) => void;
  onReject: (id: string) => void;
  onAck: (id: string, state: "read" | "done") => void;
  onClaim: (id: string) => void;
  onComplete: (id: string) => void;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const user = message.from.agent === "user";
  const actions = messageActions(message);
  const unread = messageUnread(message) && message.state !== "held";
  return (
    <article
      className={`messages-bubble${user ? " is-user" : ""}${isReplyTarget ? " is-target" : ""}`}
      aria-label={t(
        `Message from ${agentLabel(message.from, zh)}`,
        `来自 ${agentLabel(message.from, zh)} 的消息`,
      )}
      style={{
        border: `1px solid ${isReplyTarget ? `${theme.action}66` : theme.border}`,
        background: theme.light ? "#fff" : "rgba(255,255,255,.05)",
      }}
    >
      <header className="messages-bubble-head">
        <HUDArtwork
          source={user ? "" : message.from.agent}
          size={16}
          light={light}
        />
        <strong>{agentLabel(message.from, zh)}</strong>
        {message.from.session && (
          <span style={{ color: theme.tertiary }}>
            {shortSession(message.from.session)}
          </span>
        )}
        {message.from.verified === false && (
          <Chip
            color={theme.warning}
            title={t(
              "This client sent no session identity; the message may not be attributed.",
              "此客户端没有提供会话身份，来源可能无法确认。",
            )}
          >
            <TriangleAlert size={9} aria-hidden="true" />
            {t("Unverified session", "未自证会话")}
          </Chip>
        )}
        <span style={{ flex: 1 }} />
        <Chip color={stateColor(theme, message.state)}>
          {stateNames[message.state][zh ? 1 : 0]}
        </Chip>
        <time
          dateTime={message.createdAt}
          title={exactTime(message.createdAt, zh)}
          style={{ color: theme.tertiary, fontSize: 10.5 }}
        >
          {whenLabel(message.createdAt, now, zh)}
        </time>
      </header>

      <div className="messages-bubble-body">
        {inlineMarkdown(message.text).map((line, index) => (
          <p key={index}>
            {line.length === 0
              ? "\u00a0"
              : line.map((segment, part) =>
                  segment.kind === "strong" ? (
                    <strong key={part}>{segment.text}</strong>
                  ) : segment.kind === "emphasis" ? (
                    <em key={part}>{segment.text}</em>
                  ) : segment.kind === "code" ? (
                    <code key={part}>{segment.text}</code>
                  ) : segment.kind === "link" ? (
                    // A message's URL stays text: opening it is the person's
                    // decision, never the HUD's.
                    <span
                      key={part}
                      title={segment.href}
                      className="messages-link"
                    >
                      {segment.text}
                    </span>
                  ) : (
                    <span key={part}>{segment.text}</span>
                  ),
                )}
          </p>
        ))}
      </div>

      {message.artifacts && message.artifacts.length > 0 && (
        <ul className="messages-artifacts" aria-label={t("Artifacts", "引用")}>
          {message.artifacts.map((artifact, index) => (
            <li key={`${artifact.kind}:${artifact.value}:${index}`}>
              <ArtifactChip
                artifact={artifact}
                zh={zh}
                theme={theme}
                onCopy={onCopy}
                onOpenSession={onOpenSession}
              />
              {artifact.note && (
                <span style={{ color: theme.tertiary, fontSize: 10 }}>
                  {artifact.note}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {message.constraints && message.constraints.length > 0 && (
        <div className="messages-constraints">
          <span style={{ color: theme.secondary }}>
            {t("Constraints", "约束")}
          </span>
          <ul>
            {message.constraints.map((constraint) => (
              <li key={constraint}>{constraint}</li>
            ))}
          </ul>
        </div>
      )}

      {message.state === "held" && (
        <HeldMessageActions
          message={message}
          zh={zh}
          theme={theme}
          busy={busy}
          onApprove={(force) => onApprove(message.id, force)}
          onReject={() => onReject(message.id)}
        />
      )}

      <footer className="messages-bubble-actions">
        {unread && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onAck(message.id, "read")}
          >
            <Check size={11} aria-hidden="true" />
            {t("Mark read", "标为已读")}
          </Button>
        )}
        {actions.includes("claim") && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onClaim(message.id)}
          >
            {t("Claim", "认领")}
          </Button>
        )}
        {actions.includes("complete") && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onComplete(message.id)}
          >
            <CheckCheck size={11} aria-hidden="true" />
            {t("Complete", "完成")}
          </Button>
        )}
        {actions.includes("reply") && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onReplyTo(message.id)}
          >
            {t("Reply", "回复")}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => onCopy(message.text)}>
          <Clipboard size={11} aria-hidden="true" />
          {t("Copy", "复制")}
        </Button>
        {message.from.session && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onOpenSession(message.from.session!)}
          >
            {t("Source session", "来源会话")}
          </Button>
        )}
        <span style={{ flex: 1 }} />
        {message.policy && (
          <Chip
            color={message.policy === "deny" ? red(theme) : theme.secondary}
            title={t("Policy when written", "写入时的策略")}
          >
            {policyNames[message.policy]?.[zh ? 1 : 0] ?? message.policy}
          </Chip>
        )}
      </footer>
    </article>
  );
}

function ArtifactChip({
  artifact,
  zh,
  theme,
  onCopy,
  onOpenSession,
}: {
  artifact: AgentMessageArtifact;
  zh: boolean;
  theme: Theme;
  onCopy: (text: string) => void;
  onOpenSession: (id: string) => void;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const Icon =
    artifact.kind === "file"
      ? FileCode2
      : artifact.kind === "commit"
        ? GitCommitHorizontal
        : artifact.kind === "session"
          ? User
          : Hash;
  const label =
    artifact.kind === "file"
      ? artifactName(artifact.value)
      : artifact.kind === "commit"
        ? artifact.value.slice(0, 8)
        : artifact.kind === "session"
          ? (() => {
              const session = artifactSession(artifact.value);
              return `${session.agent ? agentVendorName(session.agent) : t("Session", "会话")} · ${shortSession(session.id) ?? ""}`;
            })()
          : artifact.value;
  const session =
    artifact.kind === "session" ? artifactSession(artifact.value) : null;
  const title = `${artifact.kind}: ${artifact.value}`;
  return (
    <button
      type="button"
      className="messages-artifact"
      title={title}
      aria-label={
        artifact.kind === "session"
          ? t(`Open session ${artifact.value}`, `打开会话 ${artifact.value}`)
          : artifact.kind === "url"
            ? t(`Copy link ${artifact.value}`, `复制链接 ${artifact.value}`)
            : t(`Copy ${artifact.value}`, `复制 ${artifact.value}`)
      }
      onClick={() => {
        if (session) onOpenSession(session.id);
        else onCopy(artifact.value);
      }}
      style={{
        color: artifact.kind === "session" ? theme.action : theme.secondary,
        background: theme.light ? "rgba(0,0,0,.04)" : "rgba(255,255,255,.06)",
        border: `1px solid ${theme.border}`,
      }}
    >
      <Icon size={11} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}

function Composer({
  zh,
  theme,
  busy,
  error,
  onCancel,
  onSend,
}: {
  zh: boolean;
  theme: Theme;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSend: (draft: {
    to: string;
    kind: AgentMessageKind;
    text: string;
    subject?: string;
  }) => void;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [to, setTo] = useState("agent:codex");
  const [kind, setKind] = useState<AgentMessageKind>("note");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const valid = to.trim().length > 0 && text.trim().length > 0;
  return (
    <form
      className="messages-compose"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        onSend({
          to: to.trim(),
          kind,
          text: text.trim(),
          ...(subject.trim() ? { subject: subject.trim() } : {}),
        });
      }}
    >
      <h2>{t("New message", "新消息")}</h2>
      <p style={{ color: theme.secondary }}>
        {t(
          "Sent as you. It lands in another agent’s inbox; it never enters its transcript.",
          "以你的身份发送，消息进入对方收件箱，不会注入其 transcript。",
        )}
      </p>
      <label className="messages-field">
        <span>{t("To", "收件人")}</span>
        <Input
          value={to}
          onChange={(event) => setTo(event.target.value)}
          spellCheck={false}
          autoComplete="off"
          placeholder={t(
            "agent:codex, session:claude/<id>, channel:repo, user",
            "agent:codex、session:claude/<id>、channel:repo、user",
          )}
          aria-label={t("Recipient", "收件人")}
        />
      </label>
      <label className="messages-field">
        <span>{t("Kind", "类型")}</span>
        <select
          value={kind}
          onChange={(event) => setKind(event.target.value as AgentMessageKind)}
          aria-label={t("Message kind", "消息类型")}
          style={{
            height: 28,
            borderRadius: 6,
            border: `1px solid ${theme.border}`,
            background: theme.light ? "#fff" : "#1c1c1e",
            color: theme.text,
            fontSize: 12,
            padding: "0 8px",
          }}
        >
          {(Object.keys(kindNames) as AgentMessageKind[]).map((value) => (
            <option key={value} value={value}>
              {kindNames[value][zh ? 1 : 0]}
            </option>
          ))}
        </select>
      </label>
      <label className="messages-field">
        <span>{t("Subject", "主题")}</span>
        <Input
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          aria-label={t("Subject", "主题")}
        />
      </label>
      <label className="messages-field">
        <span>{t("Message", "正文")}</span>
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-label={t("Message body", "消息正文")}
          rows={6}
          style={{
            border: `1px solid ${theme.border}`,
            background: theme.light ? "#fff" : "#1c1c1e",
            color: theme.text,
          }}
        />
      </label>
      {error && (
        <p role="alert" style={{ color: red(theme), fontSize: 11 }}>
          {error}
        </p>
      )}
      <div className="messages-compose-actions">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          {t("Cancel", "取消")}
        </Button>
        <Button type="submit" size="sm" disabled={!valid || busy}>
          {t("Send", "发送")}
        </Button>
      </div>
    </form>
  );
}
