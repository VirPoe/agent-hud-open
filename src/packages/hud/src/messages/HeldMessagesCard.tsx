import { useState } from "react";
import { Check, MessageSquare, ShieldAlert, X } from "lucide-react";
import type { AgentMessage, Snapshot } from "@agent-hud/protocol";
import { snapshotLanguage } from "@agent-hud/ui/format";
import { usePanelServices } from "../PanelContext";
import { useGround } from "../ground";
import { alertFill, alertInk, permissionColors } from "../tokens";
import { agentVendorName } from "../agent-artwork";

/** The HUD panel's top card: messages the ask policy stopped, so nothing a
 * Bot sent reaches another Bot before a person here says so. It reads only the
 * snapshot's bounded `agentMessages`; the Messages page owns the full list. */
export function HeldMessagesCard({
  snapshot,
  light,
  maxRows = 2,
}: {
  snapshot: Snapshot;
  light: boolean;
  maxRows?: number;
}) {
  const summary = snapshot.agentMessages;
  const services = usePanelServices();
  const ground = useGround(light);
  const zh = snapshotLanguage(snapshot) === "zh";
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const held = summary?.held ?? 0;
  if (!summary || held === 0) return null;
  const waiting = summary.latest.filter((message) => message.state === "held");
  const shown = waiting.slice(0, maxRows);
  const controls = permissionColors(ground);
  const warning = alertFill("warning", ground);
  const ink = alertInk(0.78, ground);
  const secondary = alertInk(0.55, ground);
  const act = async (message: AgentMessage, action: "approve" | "reject") => {
    if (!services?.messageAction) return;
    setBusy(`${message.id}:${action}`);
    setError(null);
    try {
      await services.messageAction({ action, messageId: message.id });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section
      aria-label={t("Held messages", "待批准消息")}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        padding: "8px 9px",
        borderRadius: 9,
        border: `1px solid ${warning}55`,
        background: `${warning}14`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
        <ShieldAlert size={11} color={warning} aria-hidden="true" />
        <strong style={{ fontSize: 11, fontWeight: 600, color: ink }}>
          {t(
            `${held} message${held === 1 ? "" : "s"} need your approval`,
            `${held} 条消息待你批准`,
          )}
        </strong>
        <span style={{ flex: 1 }} />
        {services?.openMessages && (
          <button
            type="button"
            onClick={services.openMessages}
            style={{
              border: 0,
              padding: 0,
              background: "transparent",
              color: warning,
              fontSize: 10,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            {t("Review all", "查看全部")}
          </button>
        )}
      </div>
      {shown.map((message) => {
        const from = agentVendorName(message.from.agent);
        const target = message.to?.[0];
        const to = target
          ? target.kind === "channel"
            ? `#${target.value}`
            : target.kind === "user"
              ? t("you", "你")
              : target.kind === "broadcast"
                ? t("all agents", "全部智能体")
                : agentVendorName(target.agent ?? target.value)
          : t("an agent", "某个智能体");
        const working = busy?.startsWith(message.id) ?? false;
        const more = Math.max(
          0,
          (message.toCount ?? message.to?.length ?? 1) - 1,
        );
        const summary = `${from} → ${to}${more > 0 ? ` +${more}` : ""}`;
        return (
          <div
            key={message.id}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              minWidth: 0,
            }}
          >
            <MessageSquare
              size={10}
              color={secondary}
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            />
            <span
              style={{
                minWidth: 0,
                flex: 1,
                fontSize: 10.5,
                color: ink,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
              title={`${message.kind} · ${summary}`}
            >
              <strong style={{ fontWeight: 600 }}>{from}</strong>
              <span style={{ color: secondary }}> → {to} </span>
              {more > 0 && <span style={{ color: secondary }}>+{more} </span>}
              <span style={{ color: secondary }}>· {message.kind}</span>
            </span>
            <button
              type="button"
              disabled={working || !services?.messageAction}
              aria-label={t(
                `Reject the message from ${from}`,
                `拒绝来自 ${from} 的消息`,
              )}
              onClick={() => void act(message, "reject")}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 20,
                height: 20,
                borderRadius: 5,
                border: `1px solid ${controls.denyEdge}`,
                background: controls.denyFill,
                color: controls.denyText,
                cursor: working ? "default" : "pointer",
                flexShrink: 0,
              }}
            >
              <X size={9} strokeWidth={2.6} aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={working || !services?.messageAction}
              aria-label={t(
                `Approve the message from ${from}`,
                `批准来自 ${from} 的消息`,
              )}
              onClick={() => void act(message, "approve")}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 20,
                height: 20,
                borderRadius: 5,
                border: 0,
                background: controls.allowFill,
                color: controls.onAllow,
                cursor: working ? "default" : "pointer",
                flexShrink: 0,
              }}
            >
              <Check size={9} strokeWidth={2.6} aria-hidden="true" />
            </button>
          </div>
        );
      })}
      {shown.length === 0 && (
        <span style={{ fontSize: 10.5, color: secondary }}>
          {t(
            "Open the Messages page to review them.",
            "打开消息页查看并处理。",
          )}
        </span>
      )}
      {error && (
        <span role="alert" style={{ fontSize: 10, color: controls.denyText }}>
          {error}
        </span>
      )}
    </section>
  );
}
