/* The message ledger as the interface reads it: inbox threads, the actions a
 * message offers, and the recipient states behind them. The rules live in Core
 * (`core/src/messages`); nothing here decides delivery, policy or expiry — it
 * only groups, sorts and formats what Core reports. */
import type {
  AgentMessage,
  AgentMessageRecipient,
  AgentMessageState,
} from "./types";

export type MessageFilter = "all" | "unread" | "held";

export interface MessageThread {
  id: string;
  subject: string;
  /** Oldest first, as a conversation reads. */
  messages: AgentMessage[];
  unread: number;
  held: number;
  updatedAt: string;
  state: AgentMessageState;
  from: AgentMessage["from"];
  /** The recipients the thread opened with; a reply's own `to` is the sender
   * it answers, not whom the thread belongs to. */
  to: AgentMessageRecipient[] | null;
}

const timeOf = (message: AgentMessage) => {
  const value = Date.parse(message.createdAt);
  return Number.isFinite(value) ? value : 0;
};

/** A recipient row still waiting for the person's approval. The snapshot's
 * latest messages carry `to: null`, so fall back to the aggregate state. */
export function messageHeld(message: AgentMessage) {
  if (message.to?.length)
    return message.to.some((recipient) => recipient.state === "held");
  return message.state === "held";
}

/** A delivered recipient row still waiting for the person to read it. Agent
 * inbox rows do not count here; `read`/`read_all` only clear user rows. */
export function messageUnread(message: AgentMessage) {
  if (message.from.agent === "user") return false;
  if (message.to?.length)
    return message.to.some(
      (recipient) =>
        recipient.kind === "user" && recipient.state === "delivered",
    );
  return false;
}

/** The message's own text, cut for a row; the details keep the whole body. */
export function messagePreview(text: string | null | undefined, limit = 120) {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** The session an artifact names. Core's handoff artifacts use
 * `"<agent>/<sessionId>"`; an older `session:` prefix is tolerated. */
export function artifactSession(value: string) {
  const selector = value.replace(/^session:/, "");
  const slash = selector.indexOf("/");
  if (slash >= 0)
    return { agent: selector.slice(0, slash), id: selector.slice(slash + 1) };
  return { agent: null, id: selector };
}

/** Inbox threads, newest message last inside each and needing-attention
 * threads first. */
export function messageThreads(
  messages: readonly AgentMessage[],
): MessageThread[] {
  const groups = new Map<string, AgentMessage[]>();
  for (const message of messages) {
    const group = groups.get(message.threadId) ?? [];
    group.push(message);
    groups.set(message.threadId, group);
  }
  const threads: MessageThread[] = [];
  for (const [id, group] of groups) {
    group.sort((a, b) => timeOf(a) - timeOf(b) || a.id.localeCompare(b.id));
    const first = group[0];
    const last = group[group.length - 1];
    const unread = group.filter(messageUnread).length;
    const held = group.filter(messageHeld).length;
    threads.push({
      id,
      subject:
        group.find((message) => message.subject)?.subject ?? first.text ?? "",
      messages: group,
      unread,
      held,
      updatedAt: last.createdAt,
      state: held > 0 ? "held" : last.state,
      from: first.from,
      to: first.to?.length ? first.to : null,
    });
  }
  return sortThreads(threads);
}

/** Held threads first, then unread ones, then the newest. */
export function sortThreads(threads: MessageThread[]): MessageThread[] {
  const rank = (thread: MessageThread) =>
    thread.held > 0 ? 2 : thread.unread > 0 ? 1 : 0;
  return [...threads].sort(
    (a, b) =>
      rank(b) - rank(a) ||
      Date.parse(b.updatedAt) - Date.parse(a.updatedAt) ||
      a.id.localeCompare(b.id),
  );
}

/** The left column's filter and search. `labels` adds an Agent's display name
 * to the searchable text, so "OpenAI" finds a `codex` message. */
export function filterThreads(
  threads: readonly MessageThread[],
  filter: MessageFilter,
  search = "",
  labels: (agent: string) => string = (agent) => agent,
): MessageThread[] {
  const needle = search.trim().toLowerCase();
  return threads.filter((thread) => {
    if (filter === "unread" && thread.unread === 0) return false;
    if (filter === "held" && thread.held === 0) return false;
    if (!needle) return true;
    const haystack = [
      thread.subject,
      ...thread.messages.map((message) => message.text ?? ""),
      ...thread.messages.map((message) => message.from.agent),
      ...thread.messages.map((message) => labels(message.from.agent)),
      ...thread.messages.map((message) => message.from.session ?? ""),
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

/** What the page's filter chips count: the loaded ledger's unmet rows. The
 * HUD's tab badge uses the snapshot's counts, which Core bounds independently
 * of the page size. */
/** The counts a page reports. The preview fixture computes them locally; a
 * live page takes Core's numbers, which are not bound by the page size. */
export function messageCounts(messages: readonly AgentMessage[]) {
  let unread = 0;
  let userUnread = 0;
  let held = 0;
  for (const message of messages) {
    if (messageHeld(message)) held += 1;
    if (message.to?.some((recipient) => recipient.state === "delivered"))
      unread += 1;
    if (messageUnread(message)) userUnread += 1;
  }
  return { held, unread, userUnread, total: messages.length };
}

/** A thread's messages with its freshly loaded detail merged in. Detail pages
 * arrive newest-first; existing rows are kept so an older page can be added
 * without dropping the newer ones already on screen. */
export function mergeThreadMessages(
  messages: readonly AgentMessage[],
  threadId: string,
  detail: readonly AgentMessage[],
): AgentMessage[] {
  const merged = new Map<string, AgentMessage>();
  for (const message of messages)
    if (message.threadId === threadId) merged.set(message.id, message);
  for (const message of detail) merged.set(message.id, message);
  return [
    ...messages.filter((message) => message.threadId !== threadId),
    ...merged.values(),
  ];
}
