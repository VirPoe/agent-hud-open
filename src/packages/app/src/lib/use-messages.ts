/* The one place the Messages page reads the message ledger. Core's snapshot
 * carries the counts; the page and each thread arrive from the local
 * `messages` method, the same channel every other page uses. A preview build
 * (no Tauri, no engine) falls back to the typed fixture; a running app without
 * the method shows what the snapshot has and says so. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { AgentMessage, NativeMethod, Snapshot } from "./types";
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

/** The local `messages` page. Core promises these two fields and clamps the
 * page to 50 rows. */
interface MessagePage {
  items: AgentMessage[];
  nextCursor: string | null;
}

/** The local `message_action` payloads. The Agent-side actions (send, reply,
 * ack, claim) are deliberately absent: the person's UI must not impersonate a
 * caller. */
type MessageAction =
  | { action: "approve"; messageId: string; always?: boolean }
  | { action: "reject"; messageId: string }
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
  unread: number;
  held: number;
  paused: boolean;
  selectedId: string | null;
  select: (id: string) => void;
  visibleThreads: MessageThread[];
  selected: MessageThread | null;
  /** Only the local methods Core promises: approve, reject, pause, resume. */
  approve: (messageId: string, always?: boolean) => Promise<boolean>;
  reject: (messageId: string) => Promise<boolean>;
  setPaused: (paused: boolean) => Promise<boolean>;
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

function pageOf(value: unknown): MessagePage {
  const result = value as MessagePage;
  if (
    !result ||
    !Array.isArray(result.items) ||
    (result.nextCursor !== null &&
      result.nextCursor !== undefined &&
      typeof result.nextCursor !== "string")
  )
    throw new Error("The runtime returned an unsupported messages response.");
  return { items: result.items, nextCursor: result.nextCursor ?? null };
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
    const latest = snapshotRef.current.agentMessages?.latest ?? [];
    if (preview) {
      setItems(messageFixture());
      setNextCursor(null);
      setMode("preview");
      setNotice("preview");
      setError(null);
      return;
    }
    if (latest.length) {
      setItems(latest);
      setNextCursor(null);
      setMode("degraded");
      setNotice("degraded");
      setError(messageOf(failure));
      return;
    }
    setItems([]);
    setNextCursor(null);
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
      .current("messages", { limit: 50 })
      .then(pageOf)
      .then((result) => {
        if (sequence.current !== id) return;
        loaded.current = true;
        setItems(result.items);
        setNextCursor(result.nextCursor);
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
    // `fallbackTo` reads the snapshot's newest messages, which the revision covers.
  }, [active, revision, refreshKey, fallbackTo]);

  useEffect(() => {
    setPausedState(snapshot.agentMessages?.paused ?? false);
  }, [snapshot.agentMessages?.paused]);

  // A thread opens with its own read: the inbox page may be one page of many,
  // and a thread's older messages need not sit on it.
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
  const counts = useMemo(() => messageCounts(items), [items]);

  useEffect(() => {
    if (selectedId && threads.some((thread) => thread.id === selectedId))
      return;
    const next = visibleThreads[0]?.id ?? threads[0]?.id ?? null;
    if (next !== selectedId) setSelectedId(next);
  }, [threads, visibleThreads, selectedId]);

  const select = useCallback((id: string) => setSelectedId(id), []);

  const run = useCallback(
    async (payload: MessageAction, key: string) => {
      if (mode !== "live") {
        setActionError(
          mode === "preview"
            ? "Preview: approval and pause need the local engine."
            : "The local message actions are not available in this build.",
        );
        return false;
      }
      setActing(key);
      setActionError(null);
      try {
        await actionRef.current(
          "message_action",
          payload as unknown as Record<string, unknown>,
        );
        if (payload.action === "pause" || payload.action === "resume")
          setPausedState(payload.action === "pause");
        setRefreshKey((value) => value + 1);
        // The counts are the snapshot's; a successful action bumps Core's
        // revision, and this refresh asks for it without inventing a state.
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
      .current("messages", { limit: 50, cursor: nextCursor })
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
      })
      .catch((failure: unknown) => {
        if (sequence.current === id) setError(messageOf(failure));
      })
      .finally(() => setLoadingMore(false));
  }, [nextCursor, loadingMore]);

  const loadMoreThread = useCallback(() => {
    if (!selectedId || !detailCursor || detailLoadingMore) return;
    const id = selectedId;
    setDetailLoadingMore(true);
    void actionRef
      .current("messages", {
        threadId: id,
        limit: 50,
        cursor: detailCursor,
      })
      .then(pageOf)
      .then((result) => {
        setItems((previous) => mergeThreadMessages(previous, id, result.items));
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
    unread: counts.unread,
    held: counts.held,
    paused,
    selectedId,
    select,
    visibleThreads,
    selected,
    approve: (messageId, always) =>
      run(
        { action: "approve", messageId, ...(always ? { always: true } : {}) },
        `approve:${messageId}`,
      ),
    reject: (messageId) =>
      run({ action: "reject", messageId }, `reject:${messageId}`),
    setPaused: (next) =>
      run({ action: next ? "pause" : "resume" }, next ? "pause" : "resume"),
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
