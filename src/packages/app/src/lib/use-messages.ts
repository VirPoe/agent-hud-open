/* The one place the Messages page reads the message ledger. Core's snapshot
 * carries the counts and the newest messages; the rest arrives from the
 * `messages` method, the same local channel every other page uses. A preview
 * build (no Tauri, no engine) falls back to the typed fixture; a running app
 * without the channel yet shows what the snapshot has and says so. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type {
  AgentMessage,
  AgentMessageAction,
  AgentMessageThreadSummary,
  AgentMessagesResponse,
  NativeMethod,
  Snapshot,
} from "./types";
import {
  applyLocalAction,
  filterThreads,
  mergeThreadMessages,
  messageSummary,
  messageThreads,
  normalizeMessage,
  type MessageFilter,
  type MessageThread,
} from "./messages";
import { messageFixture } from "./messages-fixture";

type Action = (
  method: NativeMethod,
  params?: Record<string, unknown>,
) => Promise<unknown>;

export type MessagesMode = "live" | "preview" | "degraded" | "unavailable";

export interface MessagesState {
  mode: MessagesMode;
  notice: string | null;
  /** A read failure worth a retry line; never a thrown page. */
  error: string | null;
  loading: boolean;
  refreshing: boolean;
  threads: MessageThread[];
  unread: number;
  held: number;
  paused: boolean;
  selectedId: string | null;
  select: (id: string) => void;
  visibleThreads: MessageThread[];
  selected: MessageThread | null;
  reply: (replyTo: string, text: string, subject?: string) => Promise<boolean>;
  send: (draft: {
    to: string;
    kind: AgentMessage["kind"];
    text: string;
    subject?: string;
  }) => Promise<boolean>;
  approve: (id: string, always?: boolean) => Promise<boolean>;
  reject: (id: string) => Promise<boolean>;
  ack: (id: string, state?: "read" | "done") => Promise<boolean>;
  claim: (id: string) => Promise<boolean>;
  complete: (id: string, text?: string) => Promise<boolean>;
  setPaused: (paused: boolean) => Promise<boolean>;
  acting: string | null;
  actionError: string | null;
  clearActionError: () => void;
  refresh: () => void;
  /** True while a selected thread's detail is still being read. */
  detailLoading: boolean;
}

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

function responseOf(value: unknown): AgentMessagesResponse {
  const result = value as AgentMessagesResponse;
  if (
    !result ||
    result.kind !== "messages" ||
    !Array.isArray(result.items) ||
    (result.nextCursor !== null &&
      result.nextCursor !== undefined &&
      typeof result.nextCursor !== "string")
  )
    throw new Error("The runtime returned an unsupported messages response.");
  return { ...result, items: result.items.map(normalizeMessage) };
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
  const [summaries, setSummaries] = useState<
    AgentMessageThreadSummary[] | null
  >(null);
  const [mode, setMode] = useState<MessagesMode>("live");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(active);
  const [refreshing, setRefreshing] = useState(false);
  const [paused, setPausedState] = useState(
    snapshot.agentMessages?.paused ?? false,
  );
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const loaded = useRef(false);
  const detailTried = useRef(new Set<string>());
  const sequence = useRef(0);

  const fallbackTo = useCallback((failure: unknown) => {
    const preview = !isTauri();
    const latest = (snapshotRef.current.agentMessages?.latest ?? []).map(
      normalizeMessage,
    );
    if (preview) {
      setItems(messageFixture());
      setSummaries(null);
      setMode("preview");
      setNotice("preview");
      setError(null);
      return;
    }
    if (latest.length) {
      setItems(latest);
      setSummaries(null);
      setMode("degraded");
      setNotice("degraded");
      setError(messageOf(failure));
      return;
    }
    setItems([]);
    setSummaries(null);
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
        ...(filter === "unread" ? { unreadOnly: true } : {}),
      })
      .then(responseOf)
      .then((result) => {
        if (sequence.current !== id) return;
        loaded.current = true;
        setItems(result.items);
        setSummaries(result.threads ?? null);
        setPausedState(Boolean(result.paused));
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
  }, [active, revision, filter, refreshKey, fallbackTo]);

  // A thread Core summarised without its messages still opens: its detail is
  // one more read, and a failure leaves the row and says nothing.
  useEffect(() => {
    if (!active || mode !== "live" || !selectedId) return;
    if (items.some((message) => message.threadId === selectedId)) return;
    if (detailTried.current.has(selectedId)) return;
    detailTried.current.add(selectedId);
    let disposed = false;
    setDetailLoading(true);
    void actionRef
      .current("messages", { threadId: selectedId, limit: 50 })
      .then(responseOf)
      .then((result) => {
        if (disposed || !result.items.length) return;
        setItems((previous) =>
          mergeThreadMessages(previous, selectedId, result.items),
        );
      })
      .catch(() => {})
      .finally(() => {
        if (!disposed) setDetailLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [active, mode, selectedId, items]);

  const threads = useMemo(
    () => messageThreads(items, summaries),
    [items, summaries],
  );
  const visibleThreads = useMemo(
    () => filterThreads(threads, filter, search),
    [threads, filter, search],
  );
  const selected = useMemo(
    () => threads.find((thread) => thread.id === selectedId) ?? null,
    [threads, selectedId],
  );
  const counts = useMemo(
    () => messageSummary(items, revision, paused),
    [items, revision, paused],
  );

  useEffect(() => {
    if (selectedId && threads.some((thread) => thread.id === selectedId))
      return;
    const next = visibleThreads[0]?.id ?? threads[0]?.id ?? null;
    if (next !== selectedId) setSelectedId(next);
  }, [threads, visibleThreads, selectedId]);

  const select = useCallback((id: string) => setSelectedId(id), []);

  const run = useCallback(
    async (payload: AgentMessageAction, key: string) => {
      setActing(key);
      setActionError(null);
      const local = () =>
        setItems((previous) => applyLocalAction(previous, payload));
      if (payload.action === "pause" || payload.action === "resume")
        setPausedState(payload.action === "pause");
      if (mode === "preview") {
        local();
        setActing(null);
        return true;
      }
      try {
        await actionRef.current(
          "message_action",
          payload as unknown as Record<string, unknown>,
        );
        local();
        setRefreshKey((value) => value + 1);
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

  return {
    mode,
    notice,
    error,
    loading,
    refreshing,
    threads,
    unread: counts.unread,
    held: counts.held,
    paused,
    selectedId,
    select,
    visibleThreads,
    selected,
    reply: (replyTo, text, subject) =>
      run({ action: "reply", replyTo, text, subject }, "reply"),
    send: ({ to, kind, text, subject }) =>
      run({ action: "send", to, kind, text, subject }, "send"),
    approve: (id, always) => run({ action: "approve", id, always }, "approve"),
    reject: (id) => run({ action: "reject", id }, "reject"),
    ack: (id, state = "read") => run({ action: "ack", id, state }, "ack"),
    claim: (id) => run({ action: "claim", id }, "claim"),
    complete: (id, text) => run({ action: "complete", id, text }, "complete"),
    setPaused: (next) =>
      run({ action: next ? "pause" : "resume" }, next ? "pause" : "resume"),
    acting,
    actionError,
    clearActionError: () => setActionError(null),
    refresh: () => setRefreshKey((value) => value + 1),
    detailLoading,
  };
}
