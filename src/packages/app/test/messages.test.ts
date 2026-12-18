import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyLocalAction,
  artifactSession,
  filterThreads,
  mergeThreadMessages,
  messageActions,
  messagePreview,
  messageSummary,
  messageThreads,
  messageUnread,
  normalizeMessage,
  parseSelector,
  recipientAgent,
} from "../src/lib/messages.ts";
import { messageFixture } from "../src/lib/messages-fixture.ts";
import type { AgentMessage } from "../src/lib/types.ts";

const now = Date.parse("2026-12-18T12:00:00Z");

test("the inbox groups a conversation into one thread and puts held work first", () => {
  const threads = messageThreads(messageFixture(now));
  assert.equal(threads.length, 6);
  assert.equal(threads[0].state, "held", "a held thread leads the inbox");
  assert.equal(threads[0].subject, "交接：支付回调重构");
  const note = threads.find((thread) => thread.id === "m_1734488000_08");
  assert.equal(note?.messages.length, 2, "the note and the user's reply");
  assert.equal(note?.unread, 1, "the user's own reply is not unread");
  assert.deepEqual(
    note?.to,
    { kind: "user", value: "user" },
    "a reply's own recipient does not replace the thread's",
  );
  assert.deepEqual(
    note?.messages.map((message) => message.from.agent),
    ["cursor", "user"],
    "oldest first, as a conversation reads",
  );
});

test("a thread Core summarises without its messages keeps its place", () => {
  const threads = messageThreads(
    [],
    [
      {
        id: "m_1",
        subject: "Summary only",
        unread: 2,
        held: 0,
        count: 2,
        updatedAt: "2026-12-18T10:00:00Z",
        state: "delivered",
        from: { agent: "claude", session: "s1" },
        to: { kind: "user", value: "user" },
      },
    ],
  );
  assert.equal(threads.length, 1);
  assert.equal(threads[0].messages.length, 0);
  assert.equal(threads[0].unread, 2);
});

test("the filter keeps held and unread threads, and searches the body and labels", () => {
  const threads = messageThreads(messageFixture(now));
  const labels = (agent: string) => (agent === "codex" ? "OpenAI" : agent);
  assert.ok(filterThreads(threads, "held").every((thread) => thread.held > 0));
  assert.ok(
    filterThreads(threads, "unread").every((thread) => thread.unread > 0),
  );
  assert.deepEqual(
    filterThreads(threads, "all", "OpenAI", labels).map((thread) => thread.id),
    ["m_1734496000_41", "m_1734470000_03"],
    "an agent's display name finds its messages, replies included",
  );
  assert.deepEqual(filterThreads(threads, "all", "没有这条", labels), []);
});

test("selectors and artifacts read as recipients and sessions", () => {
  assert.deepEqual(parseSelector("user"), { kind: "user", value: "user" });
  assert.deepEqual(parseSelector("broadcast"), {
    kind: "broadcast",
    value: "",
  });
  assert.deepEqual(parseSelector("channel:repo-agent-hud"), {
    kind: "channel",
    value: "repo-agent-hud",
  });
  assert.deepEqual(parseSelector("agent:codex"), {
    kind: "agent",
    value: "codex",
  });
  assert.deepEqual(parseSelector("session:claude/9f2c4a"), {
    kind: "session",
    value: "9f2c4a",
    agent: "claude",
    session: "9f2c4a",
  });
  assert.deepEqual(artifactSession("claude/9f2c4a"), {
    agent: "claude",
    id: "9f2c4a",
  });
  assert.deepEqual(artifactSession("session:codex/th_7a1"), {
    agent: "codex",
    id: "th_7a1",
  });
});

test("a string selector from the wire reads as a recipient", () => {
  const message = messageFixture(now)[0];
  const normalized = normalizeMessage({
    ...message,
    to: "channel:repo-agent-hud" as unknown as AgentMessage["to"],
    toSelector: null,
  });
  assert.deepEqual(normalized.to, {
    kind: "channel",
    value: "repo-agent-hud",
  });
  assert.equal(normalized.toSelector, "channel:repo-agent-hud");
  const selectorOnly = normalizeMessage({
    ...message,
    to: null,
    toSelector: "agent:qwen",
  });
  assert.deepEqual(selectorOnly.to, { kind: "agent", value: "qwen" });
});

test("an unread message counts for the agent it is addressed to, never for the person", () => {
  const messages = messageFixture(now);
  const summary = messageSummary(messages, 7);
  assert.equal(summary.revision, 7);
  assert.equal(summary.held, 1);
  assert.deepEqual(summary.byAgent, { codex: 1, claude: 1 });
  assert.equal(summary.unread, 3, "held, request and note");
  assert.ok(summary.latest.length <= 5, "the snapshot stays bounded");
  assert.equal(recipientAgent(messages[2]), null, "a note to the person");

  const own: AgentMessage = {
    ...messages[2],
    from: { agent: "user", session: null },
    createdBy: "user",
    unread: undefined,
    state: "delivered",
  };
  assert.equal(messageUnread(own), false, "the person's own message is read");
});

test("approving delivers a held message; rejecting and acking are terminal", () => {
  const messages = messageFixture(now);
  const held = messages[0];
  const approved = applyLocalAction(messages, {
    action: "approve",
    id: held.id,
    always: true,
  }).find((message) => message.id === held.id)!;
  assert.equal(approved.state, "delivered");
  assert.equal(approved.policy, "allow", "always allow writes the pair policy");

  const rejected = applyLocalAction(messages, {
    action: "reject",
    id: held.id,
  }).find((message) => message.id === held.id)!;
  assert.equal(rejected.state, "rejected");
  assert.equal(rejected.unread, false);
  assert.equal(rejected.policy, "deny");

  const read = applyLocalAction(messages, {
    action: "ack",
    id: messages[1].id,
  }).find((message) => message.id === messages[1].id)!;
  assert.equal(read.state, "read");
  assert.equal(read.unread, false);
});

test("a reply joins its thread and marks the message answered", () => {
  const messages = messageFixture(now);
  const request = messages[1];
  const next = applyLocalAction(
    messages,
    { action: "reply", replyTo: request.id, text: "是的，threadId 恒定。" },
    new Date(now),
  );
  const reply = next.at(-1)!;
  assert.equal(reply.kind, "reply");
  assert.equal(reply.threadId, request.threadId, "it stays in the same thread");
  assert.equal(reply.replyTo, request.id);
  assert.equal(reply.from.agent, "user");
  assert.equal(
    next.find((message) => message.id === request.id)?.state,
    "replied",
  );
  const thread = messageThreads(next).find(
    (item) => item.id === request.threadId,
  )!;
  assert.deepEqual(
    thread.messages.map((message) => message.from.agent),
    ["codex", "user"],
  );
});

test("a new message opens a thread with the selector it was sent to", () => {
  const next = applyLocalAction(
    messageFixture(now),
    {
      action: "send",
      to: "channel:repo-agent-hud",
      kind: "note",
      text: "今晚我不合入任何分支。",
      subject: "冻结前状态",
    },
    new Date(now),
  );
  const sent = next.at(-1)!;
  assert.equal(sent.to?.kind, "channel");
  assert.equal(sent.to?.value, "repo-agent-hud");
  assert.equal(sent.threadId, sent.id, "a new thread");
  assert.equal(sent.createdBy, "user");
  const thread = messageThreads(next).find((item) => item.id === sent.id)!;
  assert.equal(thread.subject, "冻结前状态");
});

test("a loaded thread's detail replaces only that thread's rows", () => {
  const messages = messageFixture(now);
  const first = messages[0];
  const merged = mergeThreadMessages(
    messages.filter((message) => message.threadId !== first.threadId),
    first.threadId,
    [first],
  );
  assert.equal(merged.length, messages.length);
  assert.equal(
    messageThreads(merged).find((thread) => thread.id === first.threadId)
      ?.messages.length,
    1,
  );
});

test("a message offers the action its state and kind allow", () => {
  const messages = messageFixture(now);
  assert.deepEqual(messageActions(messages[0]), ["approve", "reject", "reply"]);
  assert.ok(messageActions(messages[1]).includes("ack"));
  assert.deepEqual(
    messageActions({ ...messages[1], actions: undefined, state: "expired" }),
    ["reply"],
  );
  assert.equal(messagePreview("a".repeat(200), 20).length, 20);
  assert.equal(messagePreview(" a\n b ", 20), "a b");
});
