import { test } from "node:test";
import assert from "node:assert/strict";
import {
  artifactSession,
  filterThreads,
  mergeThreadMessages,
  messageCounts,
  messageHeld,
  messagePreview,
  messageThreads,
  messageUnread,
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
  assert.equal(note?.to?.[0]?.kind, "user");
  assert.deepEqual(
    note?.messages.map((message) => message.from.agent),
    ["cursor", "user"],
    "oldest first, as a conversation reads",
  );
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

test("artifacts read as sessions", () => {
  assert.deepEqual(artifactSession("claude/9f2c4a"), {
    agent: "claude",
    id: "9f2c4a",
  });
  assert.deepEqual(artifactSession("session:codex/th_7a1"), {
    agent: "codex",
    id: "th_7a1",
  });
});

test("recipient rows decide unread and held, and a person's own message is read", () => {
  const messages = messageFixture(now);
  const held = messages[0];
  const request = messages[1];
  const note = messages[2];
  const reply = messages[3];
  assert.equal(messageHeld(held), true);
  assert.equal(messageUnread(held), false, "held is not a delivered row");
  assert.equal(
    messageUnread(request),
    false,
    "a delivery to another agent is not the person's unread",
  );
  assert.equal(
    messageUnread(note),
    true,
    "the note is delivered to the person",
  );
  assert.equal(messageUnread(reply), false, "the person wrote it");

  const own: AgentMessage = {
    ...note,
    from: { agent: "user", session: null, verified: true },
    to: [
      {
        kind: "agent",
        value: "cursor",
        agent: "cursor",
        session: null,
        state: "delivered",
      },
    ],
  };
  assert.equal(messageUnread(own), false, "the person's own message is read");

  const snapshotLine: AgentMessage = {
    ...messages[1],
    to: null,
    state: "delivered",
  };
  assert.equal(
    messageUnread(snapshotLine),
    false,
    "a snapshot line without recipients cannot claim the person's unread",
  );
});

test("counts and previews stay a projection of the rows Core returns", () => {
  const messages = messageFixture(now);
  assert.deepEqual(messageCounts(messages), {
    held: 1,
    unread: 2,
    userUnread: 1,
    total: 8,
  });
  assert.equal(messagePreview("a".repeat(200), 20).length, 20);
  assert.equal(messagePreview(" a\n b ", 20), "a b");
  assert.equal(messagePreview(null), "");
});

test("a loaded thread's detail merges by id without dropping either page", () => {
  const messages = messageFixture(now);
  const first = messages[0];
  const newer = { ...first, id: "m_newer", createdAt: "2026-12-18T12:01:00Z" };
  const merged = mergeThreadMessages(messages, first.threadId, [newer, first]);
  const thread = messageThreads(merged).find(
    (item) => item.id === first.threadId,
  )!;
  assert.deepEqual(
    thread.messages.map((message) => message.id),
    [first.id, newer.id],
  );
  assert.equal(merged.length, messages.length + 1);
});
