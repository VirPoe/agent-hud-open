/* One thread: every message in reading order, the person's approval on a held
 * one, and a reply box. Replies take the one `message_send` path with
 * `kind:"reply"`, addressed to the sender the relay recorded. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ExternalLink,
  FileText,
  GitCommitHorizontal,
  Link2,
  MessageSquare,
  Reply,
  Send,
  ShieldAlert,
  ShieldCheck,
  User,
} from "lucide-react";
import type { AgentMessage } from "@agent-hud/protocol";
import { BotMark } from "@agent-hud/hud/BotMark";
import { Button } from "@agent-hud/ui/components/button";
import { age, resetLabel } from "@agent-hud/ui/format";
import { useFormat } from "@agent-hud/ui/format-context";
import { Notice, Pill } from "../settings/SettingsPrimitives";
import type { Text } from "../settings/SettingsPrimitives";
import {
  addressedToPerson,
  hasHeld,
  heldRecipients,
  rejectedRecipients,
  sessionArtifactId,
  threadState,
  threadTitle,
  type MessageThread,
} from "./message-model";
import {
  kindText,
  recipientText,
  senderText,
  stateText,
  stateTone,
  targetText,
} from "./labels";

export interface ThreadViewProps {
  thread: MessageThread;
  t: Text;
  busy: string | null;
  onApprove: (message: AgentMessage, always: boolean) => void;
  onReject: (message: AgentMessage) => void;
  onRevoke: (from: string, to: string) => void;
  onReply: (
    message: AgentMessage,
    text: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  onOpenSession: (id: string) => void;
}

const canReply = (message: AgentMessage) =>
  !hasHeld(message) &&
  message.state !== "expired" &&
  message.state !== "rejected" &&
  message.from.agent !== "user";

export function ThreadView({
  thread,
  t,
  busy,
  onApprove,
  onReject,
  onRevoke,
  onReply,
  onOpenSession,
}: ThreadViewProps) {
  const format = useFormat();
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    // The newest message (and a held one's decision) is at the end.
    const frame = requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [thread.id, thread.items.length]);
  useEffect(() => {
    if (replyToId && !thread.items.some((message) => message.id === replyToId))
      setReplyToId(null);
  }, [replyToId, thread.items]);
  const picked = thread.items.find((message) => message.id === replyToId);
  const fallback = [...thread.items].reverse().find(canReply);
  const replyTarget = picked && canReply(picked) ? picked : fallback;
  const state = threadState(thread);
  const title = threadTitle(thread);
  // One governance shortcut for the pair this conversation ended on; held
  // messages carry their own Allow / Deny decisions.
  const policyMessage = [...thread.items]
    .reverse()
    .find(
      (message) =>
        message.from.agent !== "user" &&
        message.to?.some((target) => target.agent),
    );
  const policyTo = policyMessage?.to?.find((target) => target.agent)?.agent;
  const denied = thread.items.some(
    (message) => rejectedRecipients(message).length > 0,
  );
  const when = (value: string) => {
    const stamp = Date.parse(value);
    if (Number.isNaN(stamp)) return value;
    const now = Date.now();
    return stamp > now
      ? resetLabel(stamp, now, format.calendar, format.language)
      : age((now - stamp) / 1000, format.language);
  };
  const beginReply = (message: AgentMessage) => {
    setReplyToId(message.id);
    setError(null);
    requestAnimationFrame(() => box.current?.focus());
  };
  const send = async () => {
    if (!replyTarget || !draft.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      const result = await onReply(replyTarget, draft);
      if (!result.ok) {
        setError(result.error ?? t("The reply was not sent.", "回复未发出。"));
        return;
      }
      setDraft("");
      setReplyToId(null);
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="messages-detail">
      <header className="messages-detail-head">
        <div className="messages-detail-title">
          <h3>{title ?? t("Conversation", "会话")}</h3>
          <p>
            {t(
              `${thread.items.length} message${thread.items.length === 1 ? "" : "s"}`,
              `${thread.items.length} 条消息`,
            )}
            {" · "}
            {targetText(thread.latest, t)}
          </p>
        </div>
        <div className="messages-detail-policy">
          {policyMessage && policyTo && state !== "held" && !denied && (
            <Button
              variant="ghost"
              size="xs"
              title={t(
                "Make this pair ask you again before the next message.",
                "让这一对 Agent 的下一条消息重新先询问你。",
              )}
              onClick={() => onRevoke(policyMessage.from.agent, policyTo)}
            >
              {t("Ask next time", "下次询问")}
            </Button>
          )}
          <Pill tone={stateTone(state)} dot>
            {stateText(state, t)}
          </Pill>
        </div>
      </header>
      <div className="messages-detail-scroll" ref={scroll}>
        {thread.items.map((message) => (
          <MessageCard
            key={message.id}
            message={message}
            t={t}
            busy={busy}
            replyTarget={replyToId === message.id}
            onApprove={onApprove}
            onReject={onReject}
            onRevoke={onRevoke}
            onReply={() => beginReply(message)}
            onOpenSession={onOpenSession}
            when={when}
          />
        ))}
      </div>
      {replyTarget ? (
        <div className="messages-reply">
          <div className="messages-reply-head">
            <Reply size={13} />
            <span>
              {t("Replying to", "回复")} {senderText(replyTarget.from.agent, t)}
              {replyTarget.subject ? ` · ${replyTarget.subject}` : ""}
            </span>
            {replyToId && (
              <button
                type="button"
                className="messages-link"
                onClick={() => setReplyToId(null)}
              >
                {t("Cancel", "取消")}
              </button>
            )}
          </div>
          <textarea
            ref={box}
            className="messages-textarea is-reply"
            rows={3}
            value={draft}
            maxLength={8000}
            placeholder={t("Write a reply…", "写一条回复…")}
            onChange={(event) => setDraft(event.target.value)}
          />
          {error && <Notice tone="error">{error}</Notice>}
          <div className="messages-reply-actions">
            <span className="messages-muted">
              {t("Sent as you", "以你的身份发送")}
            </span>
            <Button
              size="sm"
              disabled={sending || !draft.trim()}
              onClick={() => void send()}
            >
              <Send size={14} />
              {sending
                ? t("Sending…", "正在发送…")
                : t("Send reply", "发送回复")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="messages-reply is-closed">
          <MessageSquare size={14} />
          <span>
            {t(
              "This message ended; a new message starts a new thread.",
              "这条消息已经结束；新消息会开启一个新线程。",
            )}
          </span>
        </div>
      )}
    </div>
  );
}

function MessageCard({
  message,
  t,
  busy,
  replyTarget,
  onApprove,
  onReject,
  onRevoke,
  onReply,
  onOpenSession,
  when,
}: {
  message: AgentMessage;
  t: Text;
  busy: string | null;
  replyTarget: boolean;
  onApprove: (message: AgentMessage, always: boolean) => void;
  onReject: (message: AgentMessage) => void;
  onRevoke: (from: string, to: string) => void;
  onReply: () => void;
  onOpenSession: (id: string) => void;
  when: (value: string) => string;
}) {
  const held = heldRecipients(message);
  const rejected = rejectedRecipients(message);
  const person = message.from.agent === "user";
  const pending = busy === message.id;
  return (
    <article
      className={`messages-card${replyTarget ? " is-reply-target" : ""}${person ? " is-person" : ""}`}
      data-message-id={message.id}
    >
      <header className="messages-card-head">
        {person ? (
          <span className="messages-avatar is-person" aria-hidden="true">
            <User size={14} />
          </span>
        ) : (
          <BotMark source={message.from.agent} size={22} state="idle" />
        )}
        <span className="messages-sender">
          {senderText(message.from.agent, t)}
          {message.from.session && (
            <span className="messages-muted">
              {" "}
              · {message.from.session.slice(0, 8)}
            </span>
          )}
        </span>
        <Pill tone="gray">{kindText(message.kind, t)}</Pill>
        {!message.from.verified && !person && (
          <span
            className="messages-unverified"
            title={t(
              "The relay did not name a session.",
              "中继没有提供会话标识。",
            )}
          >
            <ShieldAlert size={12} />
            {t("No session", "无会话")}
          </span>
        )}
        <time className="messages-time" dateTime={message.createdAt}>
          {when(message.createdAt)}
        </time>
      </header>
      {message.subject && (
        <h4 className="messages-subject">{message.subject}</h4>
      )}
      {message.text ? (
        <p className="messages-text">{message.text}</p>
      ) : (
        <p className="messages-text is-purged">
          {t("The body was removed by retention.", "正文已按保留期清除。")}
        </p>
      )}
      {message.artifacts && message.artifacts.length > 0 && (
        <div className="messages-artifacts">
          {message.artifacts.map((artifact, index) => (
            <Artifact
              key={`${artifact.kind}:${artifact.value}:${index}`}
              artifact={artifact}
              onOpenSession={onOpenSession}
            />
          ))}
        </div>
      )}
      {message.constraints && message.constraints.length > 0 && (
        <ul className="messages-constraints">
          {message.constraints.map((constraint) => (
            <li key={constraint}>{constraint}</li>
          ))}
        </ul>
      )}
      <div className="messages-card-meta">
        <span className="messages-muted">
          {t("To", "发给")} {targetText(message, t)}
        </span>
        {message.to && message.to.length > 0 && (
          <div className="messages-recipients">
            {message.to.map((target) => (
              <span
                className={`messages-recipient is-${target.state}`}
                key={`${target.kind}:${target.value}`}
              >
                {recipientText(target, t)} · {stateText(target.state, t)}
              </span>
            ))}
          </div>
        )}
        {addressedToPerson(message) && (
          <Pill tone="blue" dot>
            {t("For you", "给你的")}
          </Pill>
        )}
      </div>
      {held.length > 0 && (
        <div className="messages-held">
          <div className="messages-held-copy">
            <ShieldCheck size={14} />
            <span>
              {t(
                "This message is waiting for your decision.",
                "这条消息在等你决定是否放行。",
              )}
            </span>
          </div>
          <div className="messages-held-actions">
            <Button
              size="xs"
              disabled={pending}
              onClick={() => onApprove(message, false)}
            >
              {t("Allow once", "允许一次")}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={pending}
              onClick={() => onApprove(message, true)}
            >
              {t("Always allow", "始终允许")}
            </Button>
            <Button
              size="xs"
              variant="destructive"
              disabled={pending}
              onClick={() => onReject(message)}
            >
              {t("Deny", "拒绝")}
            </Button>
          </div>
          <p className="messages-held-note">
            {t(
              "Always allow records allow for this pair; Deny records deny. Both can be restored to ask.",
              "「始终允许」会为这一对 Agent 记录 allow；「拒绝」记录 deny。两者都可以恢复为 ask。",
            )}
          </p>
        </div>
      )}
      {rejected.length > 0 && (
        <div className="messages-held is-rejected">
          <div className="messages-held-copy">
            <ShieldAlert size={14} />
            <span>
              {t(
                "This pair is denied. Restore it to ask for the next message.",
                "这一对 Agent 已被拒绝。恢复为询问后，下一条消息会重新等你决定。",
              )}
            </span>
          </div>
          <div className="messages-held-actions">
            {rejected.map((target) => (
              <Button
                key={target.agent}
                size="xs"
                variant="outline"
                disabled={pending}
                onClick={() => onRevoke(message.from.agent, target.agent!)}
              >
                {t("Restore to ask", "恢复为询问")} ·{" "}
                {senderText(target.agent!, t)}
              </Button>
            ))}
          </div>
        </div>
      )}
      <footer className="messages-card-actions">
        <span className="messages-muted">
          {message.expiresAt
            ? t(
                `Expires in ${when(message.expiresAt)}`,
                `${when(message.expiresAt)} 后过期`,
              )
            : t("No expiry", "不过期")}
        </span>
        {canReply(message) && (
          <Button variant="ghost" size="xs" onClick={onReply}>
            <Reply size={12} />
            {t("Reply", "回复")}
          </Button>
        )}
      </footer>
    </article>
  );
}

function Artifact({
  artifact,
  onOpenSession,
}: {
  artifact: NonNullable<AgentMessage["artifacts"]>[number];
  onOpenSession: (id: string) => void;
}) {
  const icon = artifactIcon(artifact.kind);
  const label = artifact.note || artifact.value;
  if (artifact.kind === "session") {
    const id = sessionArtifactId(artifact.value);
    return (
      <button
        type="button"
        className="messages-artifact is-action"
        disabled={!id}
        title={artifact.value}
        onClick={() => id && onOpenSession(id)}
      >
        {icon}
        <span>{label}</span>
        <ExternalLink size={11} />
      </button>
    );
  }
  if (artifact.kind === "url" && /^https?:\/\//i.test(artifact.value)) {
    return (
      <a
        className="messages-artifact is-action"
        href={artifact.value}
        target="_blank"
        rel="noreferrer"
        title={artifact.value}
      >
        {icon}
        <span>{label}</span>
        <ExternalLink size={11} />
      </a>
    );
  }
  return (
    <span className="messages-artifact" title={artifact.value}>
      {icon}
      <span>{label}</span>
    </span>
  );
}

function artifactIcon(
  kind: NonNullable<AgentMessage["artifacts"]>[number]["kind"],
): ReactNode {
  if (kind === "file") return <FileText size={12} />;
  if (kind === "commit") return <GitCommitHorizontal size={12} />;
  if (kind === "url") return <Link2 size={12} />;
  return <MessageSquare size={12} />;
}
