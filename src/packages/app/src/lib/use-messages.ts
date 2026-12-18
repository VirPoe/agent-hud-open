/* The one place the Messages page reads the message ledger. Core's snapshot
 * carries the marks; the page, a thread, its counts and the always-allow list
 * arrive from the local `messages` method. A preview build (no Tauri, no
 * engine) falls back to the typed fixture; a running app without the method
 * shows what the snapshot has and says so. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type {
  AgentMessage,
  AgentMessageCounts,
  AgentMessagePage,
  AgentMessagePermission,
  NativeMethod,
  Snapshot,
} from "./types";
import {
  filterThreads,
  mergeThreadMessages,
  messageCounts,
  messageThreads,
  type MessageFilter,
  type MessageThread,
} from "./messages";
import { messageFixture } from "./messages-fixture";

type Action = (
  method: NativeMethod,
  params?: Record<string, unknown>,
) => Promise<unknown>;

/** The payloads `message_action` accepts. The Agent-side methods (send as an
 * agent, claim, ack as an agent) stay on the MCP channel and are not here. */
export type MessageAction =
  | { action: "approve"; messageId: string; always?: boolean }
  | { action: "reject"; messageId: string }
  | { action: "read" | "ack"; messageId: string }
  | { action: "read_all" }
  | {
      action: "send";
      to: string;
      text: string;
      kind?: AgentMessage["kind"];
      subject?: string;
    }
  | { action: "reply"; messageId: string; text: string; subject?: string }
  | { action: "revoke_permission"; fromAgent: string; toAgent: string }
  | { action: "pause" | "resume" };

export type MessagesMode = "live" | "preview" | "degraded" | "unavailable";

export interface MessagesState {
  mode: MessagesMode;
  notice: string | null;
  /** A read failure worth a retry line; never a thrown page. */
  error: string | null;
  loading: boolean;
  refreshing: boolean;
  loadingMore: boolean;
  threads: MessageThread[];
  counts: AgentMessageCounts;
  permissions: AgentMessagePermission[];
  paused: boolean;
  selectedId: string | null;
  select: (id: string) => void;
  visibleThreads: MessageThread[];
  selected: MessageThread | null;
  /** Send as the person; Core writes `from=user` and delivers immediately. */
  send: (draft: {
    to: string;
    text: string;
    kind?: AgentMessage["kind"];
    subject?: string;
  }) => Promise<boolean>;
  /** Reply to the message's original sender, in its thread. */
  reply: (
    messageId: string,
    text: string,
    subject?: string,
  ) => Promise<boolean>;
  /** Clear one message's user-side unread row. */
  read: (messageId: string) => Promise<boolean>;
  /** Clear every user-side unread row; returns how many changed. */
  readAll: () => Promise<boolean>;
  approve: (messageId: string, always?: boolean) => Promise<boolean>;
  reject: (messageId: string) => Promise<boolean>;
  setPaused: (paused: boolean) => Promise<boolean>;
  revokePermission: (fromAgent: string, toAgent: string) => Promise<boolean>;
  acting: string | null;
  actionError: string | null;
  clearActionError: () => void;
  refresh: () => void;
  loadMore: () => void;
  hasMore: boolean;
  /** True while a selected thread's detail is still being read. */
  detailLoading: boolean;
  detailError: string | null;
  loadMoreThread: () => void;
  detailHasMore: boolean;
}

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

const zeroCounts = (): AgentMessageCounts => ({
  held: 0,
  unread: 0,
  userUnread: 0,
  total: 0,
});

function pageOf(value: unknown): AgentMessagePage {
  const result = value as AgentMessagePage;
  if (
    !result ||
    !Array.isArray(result.items) ||
    (result.nextCursor !== null &&
      result.nextCursor !== undefined &&
      typeof result.nextCursor !== "string") ||
    !result.counts ||
    typeof result.counts.userUnread !== "number" ||
    !Array.isArray(result.permissions)
  )
    throw new Error("The runtime returned an unsupported messages response.");
  return {
    items: result.items,
    nextCursor: result.nextCursor ?? null,
    counts: result.counts,
    permissions: result.permissions,
  };
}

function refusedMessage(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const result = value as Record<string, unknown>;
  if (result.refused !== true) return null;
  return typeof result.message === "string"
    ? result.message
    : "The message was refused.";
}

export function useMessages({
  snapshot,
  active,
  filter,
  search,
  action,
}: {
  snapshot: Snapshot;
  active: boolean;
  filter: MessageFilter;
  search: string;
  action: Action;
}): MessagesState {
  const actionRef = useRef(action);
  actionRef.current = action;
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const revision = snapshot.agentMessages?.revision ?? 0;
  const [items, setItems] = useState<AgentMessage[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [counts, setCounts] = useState<AgentMessageCounts>(zeroCounts);
  const [permissions, setPermissions] = useState<AgentMessagePermission[]>([]);
  const [mode, setMode] = useState<MessagesMode>("live");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(active);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [paused, setPausedState] = useState(
    snapshot.agentMessages?.paused ?? false,
  );
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailCursor, setDetailCursor] = useState<string | null>(null);
  const [detailLoadingMore, setDetailLoadingMore] = useState(false);
  const loaded = useRef(false);
  const detailTried = useRef(new Set<string>());
  const sequence = useRef(0);

  const fallbackTo = useCallback((failure: unknown) => {
    const preview = !isTauri();
    const section = snapshotRef.current.agentMessages;
    const latest = section?.latest ?? [];
    if (preview) {
      const fixture = messageFixture();
      setItems(fixture);
      setNextCursor(null);
      setCounts(messageCounts(fixture));
      setPermissions([]);
      setMode("preview");
      setNotice("preview");
      setError(null);
      return;
    }
    if (latest.length) {
      setItems(latest);
      setNextCursor(null);
      setCounts({
        held: section?.held ?? 0,
        unread: section?.unread ?? 0,
        userUnread: section?.userUnread ?? 0,
        total: latest.length,
      });
      setPermissions([]);
      setMode("degraded");
      setNotice("degraded");
      setError(messageOf(failure));
      return;
    }
    setItems([]);
    setNextCursor(null);
    setCounts(zeroCounts());
    setPermissions([]);
    setMode("unavailable");
    setNotice("unavailable");
    setError(messageOf(failure));
  }, []);

  useEffect(() => {
    if (!active) return;
    const id = ++sequence.current;
    detailTried.current.clear();
    if (loaded.current) setRefreshing(true);
    else setLoading(true);
    setError(null);
    void actionRef
      .current("messages", {
        limit: 50,
        ...(filter === "held" ? { heldOnly: true } : {}),
        ...(filter === "unread" ? { unreadOnly: true } : {}),
      })
      .then(pageOf)
      .then((result) => {
        if (sequence.current !== id) return;
        loaded.current = true;
        setItems(result.items);
        setNextCursor(result.nextCursor);
        setCounts(result.counts);
        setPermissions(result.permissions);
        setMode("live");
        setNotice(null);
        setError(null);
      })
      .catch((failure: unknown) => {
        if (sequence.current === id) fallbackTo(failure);
      })
      .finally(() => {
        if (sequence.current !== id) return;
        setLoading(false);
        setRefreshing(false);
        loaded.current = true;
      });
    return () => {
      sequence.current += 1;
    };
    // `fallbackTo` reads the snapshot's section, which the revision covers.
  }, [active, revision, filter, refreshKey, fallbackTo]);

  useEffect(() => {
    setPausedState(snapshot.agentMessages?.paused ?? false);
  }, [snapshot.agentMessages?.paused]);

  // A thread opens with its own read: the filtered inbox page may not contain
  // the thread's older messages.
  useEffect(() => {
    if (!active || mode !== "live" || !selectedId) return;
    const key = `${selectedId}:${revision}:${refreshKey}`;
    if (detailTried.current.has(key)) return;
    detailTried.current.add(key);
    let disposed = false;
    setDetailLoading(true);
    setDetailError(null);
    setDetailCursor(null);
    void actionRef
      .current("messages", { threadId: selectedId, limit: 50 })
      .then(pageOf)
      .then((result) => {
        if (disposed) return;
        setItems((previous) =>
          mergeThreadMessages(previous, selectedId, result.items),
        );
        setCounts(result.counts);
        setPermissions(result.permissions);
        setDetailCursor(result.nextCursor);
      })
      .catch((failure: unknown) => {
        if (!disposed) setDetailError(messageOf(failure));
      })
      .finally(() => {
        if (!disposed) setDetailLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [active, mode, selectedId, revision, refreshKey]);

  const threads = useMemo(() => messageThreads(items), [items]);
  const visibleThreads = useMemo(
    () => filterThreads(threads, filter, search),
    [threads, filter, search],
  );
  const selected = useMemo(
    () => threads.find((thread) => thread.id === selectedId) ?? null,
    [threads, selectedId],
  );

  useEffect(() => {
    if (selectedId && threads.some((thread) => thread.id === selectedId))
      return;
    const next = visibleThreads[0]?.id ?? threads[0]?.id ?? null;
    if (next !== selectedId) setSelectedId(next);
  }, [threads, visibleThreads, selectedId]);

  const select = useCallback((id: string) => {
    setSelectedId(id);
    setDetailCursor(null);
  }, []);

  const run = useCallback(
    async (payload: MessageAction, key: string) => {
      if (mode !== "live") {
        setActionError(
          mode === "preview"
            ? "Preview: message actions need the local engine."
            : "The local message actions are not available in this build.",
        );
        return false;
      }
      setActing(key);
      setActionError(null);
      try {
        const result = await actionRef.current(
          "message_action",
          payload as unknown as Record<string, unknown>,
        );
        const refused = refusedMessage(result);
        if (refused) {
          setActionError(refused);
          return false;
        }
        if (payload.action === "pause" || payload.action === "resume")
          setPausedState(payload.action === "pause");
        setRefreshKey((value) => value + 1);
        // Counts are the snapshot's; a write bumps Core's revision, and this
        // asks for it without inventing a local state.
        void actionRef.current("refresh").catch(() => {});
        return true;
      } catch (failure) {
        setActionError(messageOf(failure));
        return false;
      } finally {
        setActing(null);
      }
    },
    [mode],
  );

  const loadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return;
    const id = sequence.current;
    setLoadingMore(true);
    void actionRef
      .current("messages", {
        limit: 50,
        after: nextCursor,
        ...(filter === "held" ? { heldOnly: true } : {}),
        ...(filter === "unread" ? { unreadOnly: true } : {}),
      })
      .then(pageOf)
      .then((result) => {
        if (sequence.current !== id) return;
        setItems((previous) => {
          const seen = new Set(previous.map((message) => message.id));
          return [
            ...previous,
            ...result.items.filter((message) => !seen.has(message.id)),
          ];
        });
        setNextCursor(result.nextCursor);
        setCounts(result.counts);
        setPermissions(result.permissions);
      })
      .catch((failure: unknown) => {
        if (sequence.current === id) setError(messageOf(failure));
      })
      .finally(() => setLoadingMore(false));
  }, [nextCursor, loadingMore, filter]);

  const loadMoreThread = useCallback(() => {
    if (!selectedId || !detailCursor || detailLoadingMore) return;
    const id = selectedId;
    setDetailLoadingMore(true);
    void actionRef
      .current("messages", {
        threadId: id,
        limit: 50,
        after: detailCursor,
      })
      .then(pageOf)
      .then((result) => {
        setItems((previous) => mergeThreadMessages(previous, id, result.items));
        setCounts(result.counts);
        setPermissions(result.permissions);
        setDetailCursor(result.nextCursor);
      })
      .catch((failure: unknown) => setDetailError(messageOf(failure)))
      .finally(() => setDetailLoadingMore(false));
  }, [selectedId, detailCursor, detailLoadingMore]);

  return {
    mode,
    notice,
    error,
    loading,
    refreshing,
    loadingMore,
    threads,
    counts,
    permissions,
    paused,
    selectedId,
    select,
    visibleThreads,
    selected,
    send: (draft) =>
      run(
        {
          action: "send",
          to: draft.to,
          text: draft.text,
          ...(draft.kind ? { kind: draft.kind } : {}),
          ...(draft.subject ? { subject: draft.subject } : {}),
        },
        "send",
      ),
    reply: (messageId, text, subject) =>
      run(
        {
          action: "reply",
          messageId,
          text,
          ...(subject ? { subject } : {}),
        },
        `reply:${messageId}`,
      ),
    read: (messageId) =>
      run({ action: "read", messageId }, `read:${messageId}`),
    readAll: () => run({ action: "read_all" }, "read_all"),
    approve: (messageId, always) =>
      run(
        { action: "approve", messageId, ...(always ? { always: true } : {}) },
        `approve:${messageId}`,
      ),
    reject: (messageId) =>
      run({ action: "reject", messageId }, `reject:${messageId}`),
    setPaused: (next) =>
      run({ action: next ? "pause" : "resume" }, next ? "pause" : "resume"),
    revokePermission: (fromAgent, toAgent) =>
      run(
        { action: "revoke_permission", fromAgent, toAgent },
        `revoke:${fromAgent}:${toAgent}`,
      ),
    acting,
    actionError,
    clearActionError: () => setActionError(null),
    refresh: () => setRefreshKey((value) => value + 1),
    loadMore,
    hasMore: Boolean(nextCursor),
    detailLoading,
    detailError,
    loadMoreThread,
    detailHasMore: Boolean(detailCursor) || detailLoadingMore,
  };
}
