/* The message ledger as the interface reads it: inbox threads, the actions a
 * message offers, and the local projection an action leaves behind. The rules
 * live in Core (`core/src/messages`); nothing here decides delivery, policy or
 * expiry — it only groups, sorts and formats what Core reports. */
import type {
  AgentMessage,
  AgentMessageAction,
  AgentMessageActionName,
  AgentMessageParticipant,
  AgentMessageRecipient,
  AgentMessageState,
  AgentMessageThreadSummary,
  AgentMessagesSummary,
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
  from: AgentMessageParticipant;
  to: AgentMessageRecipient | null;
}

const timeOf = (message: AgentMessage) => {
  const value = Date.parse(message.createdAt);
  return Number.isFinite(value) ? value : 0;
};

/** Whether this message still asks for the person's attention. Core sends
 * `unread`; without it, a delivered or queued message from an Agent is unread,
 * and a held one always is. */
export function messageUnread(message: AgentMessage) {
  if (typeof message.unread === "boolean") return message.unread;
  if (message.createdBy === "user" || message.from.agent === "user")
    return false;
  return (
    message.state === "delivered" ||
    message.state === "queued" ||
    message.state === "held"
  );
}

export const messageHeld = (message: AgentMessage) => message.state === "held";

/** A read from Core may carry the selector as a string, as the MCP tools do;
 * normalize it once at the boundary so the page reads one shape. */
export function normalizeMessage(message: AgentMessage): AgentMessage {
  const to = message.to as unknown;
  if (typeof to === "string")
    return {
      ...message,
      to: parseSelector(to),
      toSelector: message.toSelector ?? to,
    };
  if (!to && message.toSelector)
    return { ...message, to: parseSelector(message.toSelector) };
  return message;
}

/** The message's own text, cut for a row; the details keep the whole body. */
export function messagePreview(text: string | null | undefined, limit = 120) {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** Who an action addresses, for the recipient label. */
export function parseSelector(value: string): AgentMessageRecipient {
  const selector = value.trim();
  if (!selector || selector === "user") return { kind: "user", value: "user" };
  if (selector === "broadcast") return { kind: "broadcast", value: "" };
  const [head, ...rest] = selector.split(":");
  const tail = rest.join(":");
  if (head === "channel" && tail) return { kind: "channel", value: tail };
  if (head === "agent" && tail) return { kind: "agent", value: tail };
  if (head === "session" && tail) {
    const slash = tail.indexOf("/");
    return slash >= 0
      ? {
          kind: "session",
          value: tail.slice(slash + 1),
          agent: tail.slice(0, slash),
          session: tail.slice(slash + 1),
        }
      : { kind: "session", value: tail };
  }
  return { kind: "agent", value: selector };
}

/** The session an artifact names, in either `agent/id` or `session:agent/id` form. */
export function artifactSession(value: string) {
  const selector = value.replace(/^session:/, "");
  const slash = selector.indexOf("/");
  if (slash >= 0)
    return { agent: selector.slice(0, slash), id: selector.slice(slash + 1) };
  return { agent: null, id: selector };
}

/** A message's actions, together with what its state allows. Core may send
 * them; a state alone still offers the action a person would take. */
export function messageActions(
  message: AgentMessage,
): AgentMessageActionName[] {
  if (message.actions?.length) return message.actions;
  if (message.state === "held") return ["approve", "reject", "reply"];
  if (message.state === "delivered" || message.state === "queued") {
    const actions: AgentMessageActionName[] = ["ack"];
    if (message.kind === "request" || message.kind === "handoff")
      actions.push("reply");
    return actions;
  }
  if (message.state === "claimed") return ["complete", "reply"];
  return message.kind === "note" || message.kind === "broadcast"
    ? []
    : ["reply"];
}

/** Inbox threads, newest message last inside each and needing-attention
 * threads first. A thread Core summarises without messages keeps its place;
 * its detail is then queried when it opens. */
export function messageThreads(
  messages: readonly AgentMessage[],
  summaries?: readonly AgentMessageThreadSummary[] | null,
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
      subject: group.find((message) => message.subject)?.subject ?? first.text,
      messages: group,
      unread,
      held,
      updatedAt: last.createdAt,
      state: held > 0 ? "held" : last.state,
      from: first.from,
      // The thread keeps the recipient it opened with; a reply's own `to` is
      // the sender it answers, not whom the thread belongs to.
      to: first.to ?? last.to ?? null,
    });
  }
  for (const summary of summaries ?? []) {
    if (groups.has(summary.id)) continue;
    threads.push({
      id: summary.id,
      subject: summary.subject ?? "",
      messages: [],
      unread: summary.unread,
      held: summary.held,
      updatedAt: summary.updatedAt,
      state: summary.state,
      from: summary.from,
      to: summary.to ?? null,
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
      ...thread.messages.map((message) => message.text),
      ...thread.messages.map((message) => message.from.agent),
      ...thread.messages.map((message) => labels(message.from.agent)),
      ...thread.messages.map((message) => message.from.session ?? ""),
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

/** The Agent an unread message counts for, for the Bots' badges; a message
 * addressed to the person counts for no Bot. */
export function recipientAgent(message: AgentMessage): string | null {
  const to = message.to;
  if (!to) return null;
  if (to.kind === "agent") return to.agent ?? to.value;
  if (to.kind === "session") return to.agent ?? null;
  return null;
}

/** The snapshot-sized projection of a ledger: what the HUD needs at rest. */
export function messageSummary(
  messages: readonly AgentMessage[],
  revision = 0,
  paused = false,
): AgentMessagesSummary {
  const byAgent: Record<string, number> = {};
  let unread = 0;
  let held = 0;
  for (const message of messages) {
    if (messageHeld(message)) held += 1;
    if (!messageUnread(message)) continue;
    unread += 1;
    const agent = recipientAgent(message);
    if (agent) byAgent[agent] = (byAgent[agent] ?? 0) + 1;
  }
  const latest = [...messages]
    .sort((a, b) => timeOf(b) - timeOf(a) || b.id.localeCompare(a.id))
    .slice(0, 5)
    .map((message) => ({
      ...message,
      text: messagePreview(message.text, 200),
    }));
  return { revision, unread, held, byAgent, latest, paused };
}

let localSequence = 0;

function localId(now: Date) {
  localSequence += 1;
  return `local_${now.getTime()}_${localSequence}`;
}

/** What an action leaves in the ledger while Core catches up: the preview's
 * own message list, and the state the row shows at once. Core remains the
 * authority; a rejected call rolls this back by replacing the list. */
export function applyLocalAction(
  messages: readonly AgentMessage[],
  action: AgentMessageAction,
  now = new Date(),
): AgentMessage[] {
  const at = now.toISOString();
  const update = (
    id: string | null | undefined,
    change: (message: AgentMessage) => AgentMessage,
  ) =>
    id
      ? messages.map((message) =>
          message.id === id ? change(message) : message,
        )
      : [...messages];
  switch (action.action) {
    case "approve":
      return update(action.id, (message) => ({
        ...message,
        state: "delivered",
        policy: action.always ? "allow" : (message.policy ?? "ask"),
        unread: true,
        actions: ["ack", "reply"],
      }));
    case "reject":
      return update(action.id, (message) => ({
        ...message,
        state: "rejected",
        policy: "deny",
        unread: false,
        actions: [],
      }));
    case "ack":
      return update(action.id, (message) => ({
        ...message,
        state: action.state === "done" ? "completed" : "read",
        unread: false,
        actions: [],
      }));
    case "claim":
      return update(action.id, (message) => ({
        ...message,
        state: "claimed",
        claimedBy: "user",
        actions: ["complete", "reply"],
      }));
    case "complete":
      return update(action.id, (message) => ({
        ...message,
        state: "completed",
        unread: false,
        actions: [],
      }));
    case "reply": {
      const target = messages.find((message) => message.id === action.replyTo);
      if (!target) return [...messages];
      const id = localId(now);
      const reply: AgentMessage = {
        id,
        threadId: target.threadId,
        replyTo: target.id,
        kind: "reply",
        from: { agent: "user", session: null, verified: true },
        to: {
          kind: target.from.session ? "session" : "agent",
          value: target.from.session ?? target.from.agent,
          agent: target.from.agent,
          session: target.from.session ?? null,
        },
        createdBy: "user",
        state: "delivered",
        policy: "allow",
        subject: action.subject ?? target.subject ?? null,
        text: action.text,
        createdAt: at,
        unread: false,
        actions: ["ack"],
      };
      return [
        ...messages.map<AgentMessage>((message) =>
          message.id === target.id
            ? { ...message, state: "replied", unread: false }
            : message,
        ),
        reply,
      ];
    }
    case "send": {
      const id = localId(now);
      const to = parseSelector(action.to);
      const sent: AgentMessage = {
        id,
        threadId: id,
        kind: action.kind,
        from: { agent: "user", session: null, verified: true },
        to,
        toSelector: action.to,
        createdBy: "user",
        state: "delivered",
        policy: "allow",
        subject: action.subject ?? null,
        text: action.text,
        createdAt: at,
        unread: false,
        actions: ["ack"],
      };
      return [...messages, sent];
    }
    case "pause":
    case "resume":
    case "revoke_permission":
      return [...messages];
  }
}

/** A thread's messages with its freshly loaded detail merged in. */
export function mergeThreadMessages(
  messages: readonly AgentMessage[],
  threadId: string,
  detail: readonly AgentMessage[],
): AgentMessage[] {
  const others = messages.filter((message) => message.threadId !== threadId);
  return [...others, ...detail];
}
