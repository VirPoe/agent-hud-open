import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentMessage, Snapshot } from "@agent-hud/protocol";
import {
  channelNames,
  composeTargets,
  enabledAgents,
  filterThreads,
  messagePreview,
  recipientNames,
  replyAddress,
  sessionArtifactId,
  threadGroups,
  threadState,
} from "../src/messages/message-model.ts";

const message = (
  input: Partial<AgentMessage> & Pick<AgentMessage, "id" | "threadId">,
): AgentMessage => {
  const { id, threadId, ...patch } = input;
  return {
    id,
    threadId,
    kind: "note",
    from: { agent: "claude", session: "s1", verified: true },
    state: "delivered",
    subject: null,
    text: "text",
    createdAt: "2026-12-18T12:00:00+00:00",
    expiresAt: null,
    to: [
      {
        kind: "agent",
        value: "codex",
        agent: "codex",
        session: null,
        state: "delivered",
      },
    ],
    ...patch,
  };
};

const snapshot = {
  settings: {
    appearance: "dark",
    language: "en",
    clientHooks: false,
    launchAtLogin: false,
    animations: true,
    hudVisible: true,
    agentMessagesBroadcast: false,
    agentMessageChannels: { repo: ["codex", "cursor"] },
  },
  providers: [
    {
      id: "claude",
      name: "Claude",
      detected: true,
      enabled: true,
      sessions: 1,
      notice: null,
    },
    {
      id: "codex",
      name: "Codex",
      detected: true,
      enabled: true,
      sessions: 1,
      notice: null,
    },
    {
      id: "cursor",
      name: "Cursor",
      detected: false,
      enabled: true,
      sessions: 0,
      notice: null,
    },
  ],
  sessions: [
    {
      id: "s1",
      title: "",
      source: "claude",
      model: "",
      cwd: null,
      updatedAt: "2026-12-18T12:00:00+00:00",
      state: "idle",
      tokens: 0,
      cost: null,
      contextPercent: null,
      logPath: null,
      parentId: null,
    },
  ],
  agentMessages: {
    revision: 2,
    unread: 1,
    held: 0,
    byAgent: { codex: 1 },
    latest: [],
    paused: false,
  },
} as unknown as Snapshot;

test("threads group by threadId, oldest first, newest conversation first", () => {
  const groups = threadGroups([
    message({
      id: "m2",
      threadId: "t1",
      createdAt: "2026-12-18T12:02:00+00:00",
    }),
    message({
      id: "m1",
      threadId: "t1",
      createdAt: "2026-12-18T12:01:00+00:00",
    }),
    message({
      id: "m3",
      threadId: "t2",
      createdAt: "2026-12-18T12:03:00+00:00",
      state: "held",
      to: [
        {
          kind: "agent",
          value: "codex",
          agent: "codex",
          session: null,
          state: "held",
        },
      ],
    }),
  ]);
  assert.deepEqual(
    groups.map((group) => group.id),
    ["t2", "t1"],
  );
  assert.deepEqual(
    groups[1].items.map((item) => item.id),
    ["m1", "m2"],
  );
  assert.equal(groups[1].unread, 2);
  assert.equal(groups[0].held, 1);
  assert.equal(threadState(groups[0]), "held");
  assert.deepEqual(groups[1].participants, ["claude", "codex"]);
});

test("filters keep only the threads with unread or held messages", () => {
  const groups = threadGroups([
    message({ id: "m1", threadId: "t1", state: "read" }),
    message({ id: "m2", threadId: "t2", state: "held" }),
    message({ id: "m3", threadId: "t3", state: "delivered" }),
  ]);
  assert.deepEqual(
    filterThreads(groups, "held").map((group) => group.id),
    ["t2"],
  );
  assert.deepEqual(
    filterThreads(groups, "unread").map((group) => group.id),
    ["t3"],
  );
  assert.equal(filterThreads(groups, "all").length, 3);
});

test("a recipient line names a person, a channel, a broadcast or agents", () => {
  const base = { id: "m", threadId: "t" } as const;
  assert.equal(
    recipientNames(
      message({
        ...base,
        to: [
          {
            kind: "user",
            value: "user",
            agent: null,
            session: null,
            state: "delivered",
          },
        ],
      }),
    ).kind,
    "user",
  );
  assert.deepEqual(
    recipientNames(
      message({
        ...base,
        to: [
          {
            kind: "channel",
            value: "repo",
            agent: "codex",
            session: null,
            state: "held",
          },
        ],
      }),
    ),
    { kind: "channel", values: ["codex"] },
  );
  assert.equal(
    recipientNames(
      message({
        ...base,
        to: [
          {
            kind: "broadcast",
            value: "codex",
            agent: "codex",
            session: null,
            state: "held",
          },
        ],
      }),
    ).kind,
    "broadcast",
  );
  assert.deepEqual(
    recipientNames(
      message({
        ...base,
        to: [
          {
            kind: "agent",
            value: "codex",
            agent: "codex",
            session: null,
            state: "delivered",
          },
          {
            kind: "agent",
            value: "cursor",
            agent: "cursor",
            session: null,
            state: "delivered",
          },
        ],
      }),
    ),
    { kind: "agent", values: ["codex", "cursor"] },
  );
});

test("compose targets come from enabled agents and declared channels", () => {
  const targets = composeTargets({
    snapshot,
    channels: channelNames(snapshot),
  });
  assert.deepEqual(
    targets.map((target) => target.value),
    ["agent:claude", "agent:codex", "channel:repo"],
  );
  const broadcast = composeTargets({
    snapshot: {
      ...snapshot,
      settings: { ...snapshot.settings, agentMessagesBroadcast: true },
    } as Snapshot,
    channels: [],
  });
  assert.ok(broadcast.some((target) => target.value === "broadcast"));
  assert.deepEqual(enabledAgents(snapshot), ["claude", "codex"]);
});

test("reply addresses and session artifacts keep the ledger's spelling", () => {
  const original = message({ id: "m", threadId: "t" });
  assert.equal(replyAddress(original), "session:claude/s1");
  assert.equal(
    replyAddress({
      ...original,
      from: { agent: "codex", session: null, verified: false },
    }),
    "agent:codex",
  );
  assert.equal(sessionArtifactId("claude/9f2c4a"), "9f2c4a");
  assert.equal(sessionArtifactId("claude"), null);
});

test("a preview collapses whitespace and cuts with an ellipsis", () => {
  assert.equal(messagePreview("  a\n b\t c  "), "a b c");
  assert.equal(messagePreview("abcdef", 4), "abc…");
  assert.equal(messagePreview(null), "");
});
