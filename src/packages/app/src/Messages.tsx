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
  Clipboard,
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
  AgentMessageRecipient,
  AgentMessageState,
  NativeMethod,
  Snapshot,
} from "./lib/types";
import {
  artifactSession,
  messageHeld,
  messagePreview,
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
  canAct = true,
  onApprove,
  onReject,
}: {
  message: AgentMessage;
  zh: boolean;
  theme: Theme;
  busy: boolean;
  /** False in preview, degraded or unavailable mode: the local action needs
   * the running engine. */
  canAct?: boolean;
  onApprove: (always: boolean) => void;
  onReject: () => void;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [always, setAlways] = useState(false);
  const from = agentLabel(message.from, zh);
  const to = recipientLabel(message.to, zh);
  const pair = message.to?.length ? `${from} → ${to}` : from;
  const disabled = busy || !canAct;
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
            `Held for your approval. ${pair} waits before anyone receives it.`,
            `此消息等待你批准：${pair}，批准后才会送达。`,
          )}
        </span>
      </div>
      {!canAct && (
        <span
          style={{ fontSize: 10.5, lineHeight: 1.4, color: theme.secondary }}
        >
          {t(
            "Approval needs the local engine; this preview can’t deliver the message.",
            "批准需要本地引擎运行；预览模式下无法真正送达。",
          )}
        </span>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            fontSize: 11,
            color: theme.secondary,
            cursor: disabled ? "default" : "pointer",
          }}
        >
          <input
            type="checkbox"
            checked={always}
            disabled={disabled}
            onChange={(event) => setAlways(event.target.checked)}
            style={{ width: 12, height: 12, margin: 0 }}
          />
          {t(`Always allow ${pair}`, `总是允许 ${pair}`)}
        </label>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          disabled={disabled}
          onClick={onReject}
          className="messages-action"
          style={compactButton(theme, "deny", disabled)}
        >
          <X size={10} strokeWidth={2.6} aria-hidden="true" />
          {t("Reject", "拒绝")}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onApprove(always)}
          className="messages-action"
          style={compactButton(theme, "allow", disabled)}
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
      opacity: busy ? 0.45 : 1,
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
      opacity: busy ? 0.45 : 1,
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
    opacity: busy ? 0.45 : 1,
  } as CSSProperties;
}

function agentLabel(participant: AgentMessage["from"], zh: boolean) {
  if (participant.agent === "user") return zh ? "你" : "You";
  if (participant.agent === "system") return zh ? "系统" : "System";
  return agentVendorName(participant.agent);
}

function participantLine(participant: AgentMessage["from"], zh: boolean) {
  const name = agentLabel(participant, zh);
  const session = shortSession(participant.session);
  return session ? `${name} · ${session}` : name;
}

function recipientOne(recipient: AgentMessageRecipient, zh: boolean) {
  switch (recipient.kind) {
    case "user":
      return zh ? "你" : "You";
    case "broadcast":
      return zh ? "全部智能体" : "All agents";
    case "channel":
      return `#${recipient.value}`;
    case "session":
      return `${agentVendorName(recipient.agent ?? recipient.value.split("/")[0] ?? recipient.value)} · ${
        shortSession(recipient.session ?? recipient.value) ?? ""
      }`;
    default:
      return zh
        ? `${agentVendorName(recipient.agent ?? recipient.value)}（任一会话）`
        : `${agentVendorName(recipient.agent ?? recipient.value)} (any session)`;
  }
}

function recipientLabel(
  recipients: AgentMessageRecipient[] | null | undefined,
  zh: boolean,
) {
  if (!recipients?.length) return zh ? "未知收件人" : "Unknown recipient";
  const labels = recipients.map((recipient) => recipientOne(recipient, zh));
  if (labels.length <= 2) return labels.join(zh ? "、" : ", ");
  return `${labels.slice(0, 2).join(zh ? "、" : ", ")} +${labels.length - 2}`;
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
  const [channelOn, setChannelOn] = useState(
    snapshot.settings.agentMessages !== false,
  );
  const listRef = useRef<HTMLUListElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const messages = useMessages({ snapshot, active, filter, search, action });
  const { selected, selectedId, visibleThreads } = messages;
  const canAct = messages.mode === "live";
  const readOnly = !canAct;

  useEffect(() => {
    setChannelOn(snapshot.settings.agentMessages !== false);
  }, [snapshot.settings.agentMessages]);

  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(null), 4000);
    return () => clearTimeout(timer);
  }, [status]);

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
            disabled
            title={t(
              "Sending as the person needs a local send action; agents send through hud_message_send.",
              "以人的身份发送需要后端提供本地发送动作；智能体通过 hud_message_send 发送。",
            )}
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
                            {recipientLabel(thread.to, zh)}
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
            {messages.hasMore && (
              <div className="messages-load-more">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={messages.loadingMore}
                  onClick={messages.loadMore}
                >
                  {messages.loadingMore
                    ? t("Loading…", "加载中…")
                    : t("Load older messages", "加载更早的消息")}
                </Button>
              </div>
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
            <p
              className="messages-backend-gap"
              role="note"
              title={t(
                "Person-side send, reply and read-ack are not in the local API yet.",
                "人侧发送、回复与已读回执尚未进入本地接口。",
              )}
            >
              {t(
                "Person send/reply/ack: not in the local API yet",
                "人侧发送/回复/已读：本地接口未提供",
              )}
            </p>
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
          {!selected ? (
            <div className="messages-empty-detail">
              <MailOpen size={26} color={theme.tertiary} aria-hidden="true" />
              <strong>
                {messages.mode === "unavailable"
                  ? t(
                      "The message channel is not available yet.",
                      "消息通道尚未就绪。",
                    )
                  : t("Pick a thread", "选择一个线程")}
              </strong>
              <span style={{ color: theme.secondary }}>
                {t(
                  "Messages from other agents wait here until you approve them.",
                  "其他智能体发来的消息会停在这里，等你批准。",
                )}
              </span>
            </div>
          ) : (
            <ThreadView
              thread={selected}
              zh={zh}
              theme={theme}
              now={now}
              light={light}
              busy={messages.acting}
              canAct={canAct}
              detailLoading={messages.detailLoading}
              detailError={messages.detailError}
              detailHasMore={messages.detailHasMore}
              loadingMore={messages.loadingMore}
              scrollRef={threadRef}
              onLoadMore={messages.loadMoreThread}
              onCopy={copy}
              onOpenSession={openSession}
              onApprove={(id, always) => {
                void messages.approve(id, always).then((ok) => {
                  if (ok) setStatus(t("Message approved", "消息已批准"));
                });
              }}
              onReject={(id) => {
                void messages.reject(id).then((ok) => {
                  if (ok) setStatus(t("Message rejected", "消息已拒绝"));
                });
              }}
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
  canAct,
  detailError,
  detailHasMore,
  loadingMore,
  scrollRef,
  onLoadMore,
  onCopy,
  onOpenSession,
  onApprove,
  onReject,
}: {
  thread: MessageThread;
  zh: boolean;
  theme: Theme;
  now: number;
  light: boolean;
  busy: string | null;
  canAct: boolean;
  detailLoading: boolean;
  detailError: string | null;
  detailHasMore: boolean;
  loadingMore: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  onLoadMore: () => void;
  onCopy: (text: string) => void;
  onOpenSession: (id: string) => void;
  onApprove: (id: string, always: boolean) => void;
  onReject: (id: string) => void;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const first = thread.messages[0];
  const last = thread.messages.at(-1);
  const replyBy = last?.replyBy ? exactTime(last.replyBy, zh) : null;
  const expires = last?.expiresAt ? exactTime(last.expiresAt, zh) : null;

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
              <span>{recipientLabel(thread.to, zh)}</span>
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
            {detailHasMore && (
              <Button
                variant="outline"
                size="sm"
                disabled={loadingMore}
                onClick={onLoadMore}
                title={t(
                  "Read the next page of this thread",
                  "读取此线程的下一页",
                )}
              >
                {loadingMore
                  ? t("Loading…", "加载中…")
                  : t("Load older", "加载更早")}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={!last?.text}
              onClick={() => {
                if (last?.text) onCopy(last.text);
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
        {detailError && (
          <p
            className="messages-hint"
            role="alert"
            style={{ color: red(theme) }}
          >
            {t(
              "Couldn’t read the rest of the thread.",
              "无法读取线程的其余部分。",
            )}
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
            canAct={canAct}
            onCopy={onCopy}
            onOpenSession={onOpenSession}
            onApprove={onApprove}
            onReject={onReject}
          />
        ))}
      </div>

      <div
        className="messages-composer messages-composer-disabled"
        aria-disabled="true"
        style={{ borderTop: `1px solid ${theme.divider}` }}
      >
        <textarea
          disabled
          rows={2}
          aria-label={t("Reply as yourself", "以你的身份回复")}
          placeholder={t(
            "Person-side reply is not available yet.",
            "人侧回复尚未提供。",
          )}
          style={{
            border: `1px solid ${theme.border}`,
            background: theme.light ? "#fff" : "#1c1c1e",
            color: theme.tertiary,
            cursor: "not-allowed",
          }}
        />
        <div className="messages-composer-actions">
          <span style={{ color: theme.tertiary }}>
            {t(
              "Agents can reply through hud_message_reply; the local API does not expose a person-side reply, so this box is read-only.",
              "智能体可通过 hud_message_reply 回复；本地接口不提供人侧回复，因此此框为只读。",
            )}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled
            style={{ opacity: 0.55 }}
            title={t(
              "Needs a local person-side reply action",
              "需要后端提供本地人侧回复动作",
            )}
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
  canAct,
  onCopy,
  onOpenSession,
  onApprove,
  onReject,
}: {
  message: AgentMessage;
  zh: boolean;
  theme: Theme;
  now: number;
  light: boolean;
  busy: boolean;
  canAct: boolean;
  onCopy: (text: string) => void;
  onOpenSession: (id: string) => void;
  onApprove: (id: string, always: boolean) => void;
  onReject: (id: string) => void;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const user = message.from.agent === "user";
  return (
    <article
      className={`messages-bubble${user ? " is-user" : ""}`}
      aria-label={t(
        `Message from ${agentLabel(message.from, zh)}`,
        `来自 ${agentLabel(message.from, zh)} 的消息`,
      )}
      style={{
        border: `1px solid ${theme.border}`,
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
        {!message.text && (
          <p style={{ color: theme.tertiary }}>
            {t("The body was purged.", "正文已清除。")}
          </p>
        )}
        {inlineMarkdown(message.text ?? "").map((line, index) => (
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

      {messageHeld(message) && (
        <HeldMessageActions
          message={message}
          zh={zh}
          theme={theme}
          busy={busy}
          canAct={canAct}
          onApprove={(force) => onApprove(message.id, force)}
          onReject={() => onReject(message.id)}
        />
      )}

      <footer className="messages-bubble-actions">
        <Button
          variant="ghost"
          size="sm"
          disabled={!message.text}
          onClick={() => {
            if (message.text) onCopy(message.text);
          }}
        >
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
        {message.to?.some((recipient) => recipient.state === "held") && (
          <Chip color={theme.warning}>{t("Held", "待批准")}</Chip>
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
