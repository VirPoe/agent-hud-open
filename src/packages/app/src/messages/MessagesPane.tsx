/* Settings → Messages: what the agents sent each other, what waits for the
 * person, and the one place their decisions are made. Reads the snapshot's
 * bounded `agentMessages` section for counts and the `messages` page for the
 * list; writes only through `message_send` and `message_action`. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Inbox, Mail, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import type { AgentMessage } from "@agent-hud/protocol";
import { BotMark } from "@agent-hud/hud/BotMark";
import { Button } from "@agent-hud/ui/components/button";
import { age } from "@agent-hud/ui/format";
import { useFormat } from "@agent-hud/ui/format-context";
import {
  Notice,
  Page,
  Pill,
  Section,
  Segments,
  ToggleRow,
  useText,
  type SettingsPaneProps,
} from "../settings/SettingsPrimitives";
import { ChannelsPane } from "./ChannelsPane";
import { ComposeDialog, type ComposeRequest } from "./ComposeDialog";
import { ThreadView } from "./ThreadView";
import {
  channelNames,
  composeTargets,
  filterThreads,
  messagePreview,
  replyAddress,
  threadGroups,
  threadState,
  threadTitle,
  type MessageFilter,
  type MessageThread,
} from "./message-model";
import {
  kindText,
  senderText,
  stateText,
  stateTone,
  targetText,
} from "./labels";

interface MessagesAnswer {
  items?: AgentMessage[];
  nextCursor?: string | null;
}

interface SendAnswer {
  id?: string;
  refused?: boolean;
  reason?: string;
  state?: string;
  threadId?: string;
  message?: string;
}

export function MessagesPane({
  snapshot,
  action,
  active = true,
}: SettingsPaneProps) {
  const t = useText(snapshot);
  const format = useFormat();
  const section = snapshot.agentMessages;
  const enabled = snapshot.settings.agentMessages === true;
  const paused =
    section?.paused ?? snapshot.settings.agentMessagesPaused === true;
  const revision = section?.revision ?? 0;
  const [items, setItems] = useState<AgentMessage[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    tone: "info" | "warning" | "error";
    text: string;
  } | null>(null);
  const [filter, setFilter] = useState<MessageFilter>("all");
  const [tab, setTab] = useState<"threads" | "channels">("threads");
  const [selected, setSelected] = useState<string | null>(null);
  const [thread, setThread] = useState<{
    id: string;
    items: AgentMessage[];
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [compose, setCompose] = useState<string | null>(null);

  const load = useCallback(
    async (append = false, cursor?: string | null) => {
      if (!enabled) return;
      setLoading(true);
      setError(null);
      try {
        const answer = (await action("messages", {
          limit: 50,
          ...(append && cursor ? { cursor } : {}),
        })) as MessagesAnswer;
        setItems((current) =>
          append
            ? mergeItems(current, answer.items ?? [])
            : (answer.items ?? []),
        );
        setCursor(answer.nextCursor ?? null);
        setMore(Boolean(answer.nextCursor));
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        setLoading(false);
      }
    },
    [action, enabled],
  );

  // The snapshot's revision changes on every message write; the list follows
  // the same wake-up as the HUD, with no second polling loop.
  useEffect(() => {
    if (!active || !enabled) {
      if (!enabled) setItems([]);
      return;
    }
    void load(false);
  }, [active, enabled, revision, load]);

  const threads = useMemo(() => threadGroups(items), [items]);
  const shown = useMemo(
    () => filterThreads(threads, filter),
    [threads, filter],
  );

  useEffect(() => {
    if (!shown.length) {
      if (selected && filter !== "all") setSelected(null);
      return;
    }
    if (!shown.some((item) => item.id === selected)) setSelected(shown[0].id);
  }, [shown, selected, filter]);

  useEffect(() => {
    if (!enabled || !selected) {
      setThread(null);
      return;
    }
    let cancelled = false;
    setThread({
      id: selected,
      items: items.filter((item) => item.threadId === selected),
    });
    void action("messages", { threadId: selected, limit: 50 })
      .then((answer) => {
        if (cancelled) return;
        setThread({
          id: selected,
          items: (answer as MessagesAnswer).items ?? [],
        });
      })
      .catch(() => {
        // The list's own copy already answers; a fuller thread is an extra.
      });
    return () => {
      cancelled = true;
    };
  }, [action, enabled, selected, revision, items]);

  const selectedThread = useMemo(() => {
    const pool =
      thread?.id === selected
        ? thread.items
        : items.filter((item) => item.threadId === selected);
    return threadGroups(pool)[0] ?? null;
  }, [items, selected, thread]);

  const unread = section?.unread ?? 0;
  const held = section?.held ?? 0;
  const channels = channelNames(snapshot);
  const targets = composeTargets({ snapshot, channels });

  const refresh = async () => {
    await load(false);
    if (selected) {
      try {
        const answer = (await action("messages", {
          threadId: selected,
          limit: 50,
        })) as MessagesAnswer;
        setThread({ id: selected, items: answer.items ?? [] });
      } catch {}
    }
  };

  const toggle = async (key: string, value: boolean) => {
    setBusy(key);
    setError(null);
    try {
      await action("set_setting", { key, value });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  const pause = async (next: boolean) => {
    setBusy("pause");
    setError(null);
    try {
      await action("message_action", {
        action: next ? "pause" : "resume",
      });
      setNotice(
        next
          ? null
          : {
              tone: "info",
              text: t("New messages are delivered again.", "新消息恢复投递。"),
            },
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  const act = async (
    message: AgentMessage,
    next: "approve" | "reject",
    always = false,
  ) => {
    setBusy(message.id);
    setError(null);
    setNotice(null);
    try {
      await action("message_action", {
        action: next,
        messageId: message.id,
        ...(next === "approve" && always ? { always: true } : {}),
      });
      setNotice({
        tone: "info",
        text:
          next === "approve"
            ? always
              ? t(
                  "Allowed, and this pair is now allow.",
                  "已允许，并将这一对 Agent 记为 allow。",
                )
              : t("Allowed once.", "已允许一次。")
            : t(
                "Denied, and this pair is now deny.",
                "已拒绝，并将这一对 Agent 记为 deny。",
              ),
      });
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (from: string, to: string) => {
    setBusy(`revoke:${from}:${to}`);
    setError(null);
    try {
      await action("message_action", {
        action: "revoke_permission",
        fromAgent: from,
        toAgent: to,
      });
      setNotice({
        tone: "info",
        text: t(
          "The pair is back to ask; the next message waits for you.",
          "这一对 Agent 已恢复为询问；下一条消息会重新等你决定。",
        ),
      });
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  // The person's own message should not wait for the person. The relay still
  // writes it through `message_send`; one `approve` delivers it, unless the
  // person left delivery paused, which stays paused.
  const settleOwn = async (answer: SendAnswer) => {
    if (answer.state !== "held" || !answer.id || paused) return answer.state;
    try {
      await action("message_action", {
        action: "approve",
        messageId: answer.id,
      });
      return "delivered";
    } catch {
      return "held";
    }
  };

  const refusal = (reason: string | undefined) => {
    if (reason === "broadcast_off")
      return t(
        "Broadcasts and channels are off in Settings → Messages.",
        "设置 → 消息里的广播与频道开关是关闭的。",
      );
    if (reason === "denied")
      return t(
        "The recipient denied messages from you.",
        "接收方拒绝了来自你的消息。",
      );
    if (reason === "rate")
      return t(
        "This address is sending too often; try again shortly.",
        "这个地址发得太频繁，请稍后再试。",
      );
    if (reason === "blocked")
      return t(
        "This pair was refused repeatedly and is paused; restore it to ask.",
        "这一对 Agent 连续被拒，已暂停；请恢复为询问。",
      );
    if (reason === "no_recipient")
      return t(
        "No agent can receive this message right now.",
        "当前没有能接收这条消息的智能体。",
      );
    return t("The message was not sent.", "消息未发出。");
  };

  const send = async (request: ComposeRequest) => {
    setError(null);
    try {
      const answer = (await action("message_send", {
        to: request.to,
        kind: request.kind,
        text: request.text,
        ...(request.subject ? { subject: request.subject } : {}),
        caller: { client: "user", sessionId: "user" },
      })) as SendAnswer;
      if (answer.refused) {
        return { ok: false, error: refusal(answer.reason) };
      }
      const state = await settleOwn(answer);
      setNotice({
        tone: state === "held" ? "warning" : "info",
        text:
          state === "held"
            ? t(
                "Sent, and it waits for your approval.",
                "已发送，正在等你批准。",
              )
            : t("Message sent.", "消息已发送。"),
      });
      await refresh();
      if (answer.threadId) {
        setFilter("all");
        setSelected(answer.threadId);
      }
      return { ok: true, held: state === "held" };
    } catch (failure) {
      return {
        ok: false,
        error: failure instanceof Error ? failure.message : String(failure),
      };
    }
  };

  const reply = async (message: AgentMessage, text: string) => {
    setError(null);
    try {
      const answer = (await action("message_send", {
        to: replyAddress(message),
        kind: "reply",
        replyTo: message.id,
        text,
        caller: { client: "user", sessionId: "user" },
      })) as SendAnswer;
      if (answer.refused) return { ok: false, error: refusal(answer.reason) };
      const state = await settleOwn(answer);
      setNotice({
        tone: state === "held" ? "warning" : "info",
        text:
          state === "held"
            ? t(
                "Reply sent, and it waits for your approval.",
                "回复已发送，正在等你批准。",
              )
            : t("Reply sent.", "回复已发送。"),
      });
      await refresh();
      return { ok: true };
    } catch (failure) {
      return {
        ok: false,
        error: failure instanceof Error ? failure.message : String(failure),
      };
    }
  };

  const openSession = async (id: string) => {
    try {
      await action("open_session", { id });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const when = (value: string) => {
    const stamp = Date.parse(value);
    return Number.isNaN(stamp)
      ? value
      : age((Date.now() - stamp) / 1000, format.language);
  };

  const status = (
    <div className="messages-status">
      {unread > 0 && (
        <Pill tone="blue" dot>
          {t(`${unread} unread`, `${unread} 条未读`)}
        </Pill>
      )}
      {held > 0 && (
        <Pill tone="orange" dot>
          {t(`${held} waiting`, `${held} 条待批`)}
        </Pill>
      )}
      {paused && <Pill tone="orange">{t("Paused", "已暂停")}</Pill>}
    </div>
  );

  return (
    <Page>
      <Section
        title={t("Agent messages", "智能体消息")}
        subtitle={t(
          "Agents leave messages in each other's inbox; first contact, broadcasts and a pause wait for you.",
          "智能体把消息留在彼此的收件箱；首次通信、广播和暂停时都会先等你决定。",
        )}
        action={status}
      >
        <ToggleRow
          title={t("Turn on messages", "开启消息")}
          subtitle={t(
            "The same switch the MCP relay checks before any message tool.",
            "MCP 中继在执行任何消息工具前检查的同一个开关。",
          )}
          checked={enabled}
          disabled={busy === "agentMessages"}
          change={(value) => void toggle("agentMessages", value)}
        />
        <ToggleRow
          title={t("Broadcasts & channels", "广播与频道")}
          subtitle={t(
            "Off by default. A broadcast or channel message always waits for you.",
            "默认关闭。广播与频道消息总是先等你批准。",
          )}
          checked={snapshot.settings.agentMessagesBroadcast === true}
          disabled={!enabled || busy === "agentMessagesBroadcast"}
          change={(value) => void toggle("agentMessagesBroadcast", value)}
        />
        <ToggleRow
          title={t("Pause delivery", "暂停投递")}
          subtitle={t(
            "Every new message is held until you resume.",
            "恢复前，所有新消息都会先被拦下。",
          )}
          checked={paused}
          disabled={!enabled || busy === "pause"}
          change={(value) => void pause(value)}
        />
      </Section>
      {paused && (
        <Notice
          tone="warning"
          action={
            <Button
              size="xs"
              variant="outline"
              disabled={busy === "pause"}
              onClick={() => void pause(false)}
            >
              {t("Resume", "恢复")}
            </Button>
          }
        >
          {t(
            "Messages are paused. Every new message waits for your decision.",
            "消息已暂停。所有新消息都会先等你决定。",
          )}
        </Notice>
      )}
      {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {!enabled ? (
        <div className="messages-empty">
          <Mail size={30} />
          <strong>{t("Agent messages are off", "智能体消息未开启")}</strong>
          <span>
            {t(
              "Turn them on above to let agents leave each other notes, requests and handoffs, all approved by you.",
              "在上方开启后，智能体才能互相留下通知、请求与交接，且都由你批准。",
            )}
          </span>
        </div>
      ) : (
        <div className="messages-pane">
          <div className="messages-toolbar">
            <Segments
              label={t("View", "视图")}
              value={tab}
              options={[
                ["threads", t("Threads", "线程")],
                ["channels", t("Channels", "频道")],
              ]}
              change={(value) => setTab(value as "threads" | "channels")}
            />
            <span className="messages-muted">
              {tab === "threads"
                ? t(
                    `${threads.length} conversation${threads.length === 1 ? "" : "s"}`,
                    `${threads.length} 个会话`,
                  )
                : t(
                    `${channels.length} channel${channels.length === 1 ? "" : "s"}`,
                    `${channels.length} 个频道`,
                  )}
            </span>
            <div className="messages-toolbar-actions">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("Refresh", "刷新")}
                title={t("Refresh", "刷新")}
                disabled={loading}
                onClick={() => void refresh()}
              >
                <RefreshCw size={14} className={loading ? "is-spinning" : ""} />
              </Button>
              <Button
                size="sm"
                disabled={!targets.length}
                onClick={() => setCompose("")}
              >
                <Plus size={14} />
                {t("New message", "新消息")}
              </Button>
            </div>
          </div>
          {tab === "channels" ? (
            <ChannelsPane
              snapshot={snapshot}
              action={action}
              active={active && tab === "channels"}
              revision={revision}
              t={t}
              onCompose={(to) => {
                setTab("threads");
                setCompose(to);
              }}
            />
          ) : (
            <div className="messages-split">
              <aside className="messages-list">
                <div className="messages-list-head">
                  <Segments
                    label={t("Filter", "筛选")}
                    value={filter}
                    options={[
                      ["all", t("All", "全部")],
                      ["unread", t("Unread", "未读")],
                      ["held", t("Waiting", "待批")],
                    ]}
                    change={(value) => setFilter(value as MessageFilter)}
                  />
                </div>
                <div className="messages-list-scroll">
                  {loading && !items.length && (
                    <div className="messages-list-note">
                      {t("Reading messages…", "正在读取消息…")}
                    </div>
                  )}
                  {!loading && !shown.length && (
                    <div className="messages-list-note">
                      {filter === "held"
                        ? t(
                            "Nothing is waiting for you.",
                            "没有等待你批准的消息。",
                          )
                        : filter === "unread"
                          ? t("No unread messages.", "没有未读消息。")
                          : t("No messages yet.", "还没有消息。")}
                    </div>
                  )}
                  {shown.map((item) => (
                    <ThreadRow
                      key={item.id}
                      thread={item}
                      t={t}
                      selected={item.id === selected}
                      when={when}
                      onSelect={() => setSelected(item.id)}
                    />
                  ))}
                  {more && (
                    <div className="messages-list-more">
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={loading}
                        onClick={() => {
                          void load(true, cursor);
                        }}
                      >
                        {t("Load older", "加载更早")}
                      </Button>
                    </div>
                  )}
                </div>
              </aside>
              {selectedThread ? (
                <ThreadView
                  key={selectedThread.id}
                  thread={selectedThread}
                  t={t}
                  busy={busy}
                  onApprove={(message, always) =>
                    void act(message, "approve", always)
                  }
                  onReject={(message) => void act(message, "reject")}
                  onRevoke={(from, to) => void revoke(from, to)}
                  onReply={reply}
                  onOpenSession={(id) => void openSession(id)}
                />
              ) : (
                <div className="messages-detail is-empty">
                  <Inbox size={26} />
                  <strong>
                    {threads.length
                      ? t("Choose a conversation", "选择一个会话")
                      : t("No messages yet", "还没有消息")}
                  </strong>
                  <span>
                    {threads.length
                      ? t(
                          "Or write a new message to an agent or a channel.",
                          "也可以给智能体或频道写一条新消息。",
                        )
                      : t(
                          "Agents can leave each other notes, requests and handoffs; they all pass through you first.",
                          "智能体可以互相留下通知、请求与交接；它们都会先经过你。",
                        )}
                  </span>
                  <Button
                    size="sm"
                    disabled={!targets.length}
                    onClick={() => setCompose("")}
                  >
                    <Plus size={14} />
                    {t("New message", "新消息")}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <div className="messages-footnote">
        <ShieldCheck size={12} />
        {t(
          "Message bodies are stored in the same local ledger as sessions; secrets are redacted before they are written.",
          "消息正文与会话记录存在同一个本地账本；写入前会先脱敏。",
        )}
      </div>
      <ComposeDialog
        open={compose !== null}
        onOpenChange={(open) => {
          if (!open) setCompose(null);
        }}
        targets={targets}
        initialTo={compose || undefined}
        onSend={send}
        t={t}
      />
    </Page>
  );
}

function ThreadRow({
  thread,
  t,
  selected,
  when,
  onSelect,
}: {
  thread: MessageThread;
  t: ReturnType<typeof useText>;
  selected: boolean;
  when: (value: string) => string;
  onSelect: () => void;
}) {
  const state = threadState(thread);
  const subject = threadTitle(thread);
  const preview = messagePreview(thread.latest.text, 90);
  return (
    <button
      type="button"
      className={`messages-thread${selected ? " is-selected" : ""}`}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
    >
      <div className="messages-thread-top">
        <BotMark source={thread.latest.from.agent} size={20} state="idle" />
        <span className="messages-thread-sender">
          {senderText(thread.latest.from.agent, t)}
        </span>
        {thread.unread > 0 && (
          <span
            className="messages-unread-dot"
            aria-label={t("Unread", "未读")}
          />
        )}
        <time dateTime={thread.latest.createdAt}>
          {when(thread.latest.createdAt)}
        </time>
      </div>
      <div className="messages-thread-subject">
        {subject ?? kindText(thread.latest.kind, t)}
      </div>
      {preview && preview !== subject && (
        <div className="messages-thread-preview">{preview}</div>
      )}
      <div className="messages-thread-meta">
        <span className="messages-muted">{targetText(thread.latest, t)}</span>
        <Pill tone={stateTone(state)}>{stateText(state, t)}</Pill>
        {thread.items.length > 1 && (
          <span className="messages-muted">· {thread.items.length}</span>
        )}
      </div>
    </button>
  );
}

function mergeItems(
  current: AgentMessage[],
  incoming: AgentMessage[],
): AgentMessage[] {
  const seen = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) seen.set(item.id, item);
  return [...seen.values()].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
}
