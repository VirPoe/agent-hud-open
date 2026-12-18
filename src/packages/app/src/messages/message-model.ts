/* The Messages page's reading of the ledger: threads grouped from the page's
 * items, what waits for the person, and the addresses a new message may name.
 * Pure functions only, so the grouping is testable without a window. */
import type { AgentMessage, Snapshot } from "@agent-hud/protocol";

export type MessageFilter = "all" | "unread" | "held";

export interface MessageThread {
  id: string;
  /** Oldest first, as a conversation reads. */
  items: AgentMessage[];
  latest: AgentMessage;
  unread: number;
  held: number;
  participants: string[];
}

const created = (message: AgentMessage) => {
  const value = Date.parse(message.createdAt);
  return Number.isNaN(value) ? 0 : value;
};

/** One thread per `threadId`, newest conversation first. */
export function threadGroups(items: AgentMessage[]): MessageThread[] {
  const grouped = new Map<string, AgentMessage[]>();
  for (const item of items) {
    const list = grouped.get(item.threadId) ?? [];
    list.push(item);
    grouped.set(item.threadId, list);
  }
  const threads: MessageThread[] = [];
  for (const [id, list] of grouped) {
    const ordered = [...list].sort((a, b) => created(a) - created(b));
    const latest = ordered[ordered.length - 1];
    const participants: string[] = [];
    for (const message of ordered) {
      if (!participants.includes(message.from.agent))
        participants.push(message.from.agent);
      for (const target of message.to ?? []) {
        const agent = target.agent ?? (target.kind === "user" ? "user" : null);
        if (agent && !participants.includes(agent)) participants.push(agent);
      }
    }
    threads.push({
      id,
      items: ordered,
      latest,
      unread: ordered.filter((message) => message.state === "delivered").length,
      held: ordered.filter(hasHeld).length,
      participants,
    });
  }
  return threads.sort((a, b) => created(b.latest) - created(a.latest));
}

/** The cutoff display of a sender or a target: an agent's source id, or "user". */
export function isPerson(agent: string | null | undefined): boolean {
  return agent === "user";
}

/** A held message has at least one recipient waiting for the person. */
export function hasHeld(message: AgentMessage): boolean {
  return (
    message.state === "held" ||
    Boolean(message.to?.some((target) => target.state === "held"))
  );
}

export function heldRecipients(message: AgentMessage) {
  return (message.to ?? []).filter(
    (target) => target.state === "held" && target.agent,
  );
}

export function rejectedRecipients(message: AgentMessage) {
  return (message.to ?? []).filter(
    (target) => target.state === "rejected" && target.agent,
  );
}

/** A thread stands for the person when one of its messages reached them. */
export function addressedToPerson(message: AgentMessage): boolean {
  return Boolean(message.to?.some((target) => target.kind === "user"));
}

export function filterThreads(
  threads: MessageThread[],
  filter: MessageFilter,
): MessageThread[] {
  if (filter === "unread") return threads.filter((thread) => thread.unread > 0);
  if (filter === "held") return threads.filter((thread) => thread.held > 0);
  return threads;
}

/** What a row says under its sender: a subject, else the first line of text. */
export function threadTitle(thread: MessageThread): string | null {
  for (const message of [...thread.items].reverse()) {
    const subject = message.subject?.trim();
    if (subject) return subject;
  }
  for (const message of [...thread.items].reverse()) {
    const text = messagePreview(message.text, 80);
    if (text) return text;
  }
  return null;
}

export function messagePreview(
  text: string | null | undefined,
  limit = 140,
): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit - 1)}…`;
}

/** The newest recipient line the row shows: "to Codex", "#repo", "you". */
export function recipientNames(message: AgentMessage): {
  kind: "user" | "channel" | "broadcast" | "agent";
  values: string[];
} {
  const targets = message.to ?? [];
  const user = targets.find((target) => target.kind === "user");
  if (user) return { kind: "user", values: [] };
  const channel = targets.find((target) => target.kind === "channel");
  if (channel) {
    // The ledger keys a channel row by its subscriber; the channel's own name
    // stays in the row's reason, which the person's page does not project.
    const values: string[] = [];
    for (const target of targets) {
      if (target.kind !== "channel") continue;
      const value = target.agent ?? target.value;
      if (value && !values.includes(value)) values.push(value);
    }
    return { kind: "channel", values };
  }
  const broadcast = targets.find((target) => target.kind === "broadcast");
  if (broadcast) return { kind: "broadcast", values: [] };
  const values: string[] = [];
  for (const target of targets) {
    const value = target.agent ?? target.session ?? target.value;
    if (value && !values.includes(value)) values.push(value);
  }
  return { kind: "agent", values };
}

/** The selectors a new message can name, from the agents and channels this
 * snapshot knows. Broadcast is offered only while its switch is on. */
export function composeTargets({
  snapshot,
  channels,
}: {
  snapshot: Snapshot;
  channels: string[];
}): { group: "agent" | "channel" | "broadcast"; value: string }[] {
  const targets: { group: "agent" | "channel" | "broadcast"; value: string }[] =
    [];
  for (const agent of enabledAgents(snapshot)) {
    targets.push({ group: "agent", value: `agent:${agent}` });
  }
  for (const channel of channels) {
    targets.push({ group: "channel", value: `channel:${channel}` });
  }
  if (snapshot.settings.agentMessagesBroadcast === true)
    targets.push({ group: "broadcast", value: "broadcast" });
  return targets;
}

/** Every agent this snapshot can address, in a stable order. */
export function enabledAgents(snapshot: Snapshot): string[] {
  const agents: string[] = [];
  const add = (agent: string | null | undefined) => {
    if (agent && agent !== "user" && !agents.includes(agent))
      agents.push(agent);
  };
  for (const provider of snapshot.providers) {
    if (provider.detected && provider.enabled) add(provider.id);
  }
  for (const session of snapshot.sessions) add(session.source);
  for (const agent of Object.keys(snapshot.agentMessages?.byAgent ?? {}))
    add(agent);
  return agents;
}

/** The channels declared in settings, in name order. */
export function channelNames(
  snapshot: Snapshot,
  discovered: string[] = [],
): string[] {
  const names = new Set<string>(discovered);
  for (const name of Object.keys(snapshot.settings.agentMessageChannels ?? {}))
    names.add(name);
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** A session artifact is `<agent>/<sessionId>`; the person's page opens the id. */
export function sessionArtifactId(value: string): string | null {
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1) return null;
  return value.slice(slash + 1);
}

/** The address a reply to `message` takes: its sender's session when named. */
export function replyAddress(message: AgentMessage): string {
  if (message.from.session)
    return `session:${message.from.agent}/${message.from.session}`;
  return `agent:${message.from.agent}`;
}

/** What the thread's badge says: a held message first, then unread, then its latest state. */
export function threadState(thread: MessageThread): AgentMessage["state"] {
  if (thread.items.some(hasHeld)) return "held";
  if (thread.items.some((message) => message.state === "delivered"))
    return "delivered";
  return thread.latest.state;
}
