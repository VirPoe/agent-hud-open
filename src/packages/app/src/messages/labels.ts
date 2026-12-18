/* The words a message row uses for a kind, a state and its recipient. */
import type { AgentMessage } from "@agent-hud/protocol";
import { agentVendorName } from "@agent-hud/hud/model";
import type { PillTone } from "../settings/SettingsPrimitives";
import { recipientNames } from "./message-model";

type Text = (en: string, zh: string) => string;

export function kindText(kind: AgentMessage["kind"], t: Text): string {
  if (kind === "note") return t("Note", "通知");
  if (kind === "request") return t("Request", "请求");
  if (kind === "reply") return t("Reply", "回复");
  if (kind === "handoff") return t("Handoff", "交接");
  return t("Broadcast", "广播");
}

export function stateText(state: AgentMessage["state"], t: Text): string {
  if (state === "queued") return t("Queued", "排队");
  if (state === "held") return t("Waiting for you", "待你批准");
  if (state === "delivered") return t("Unread", "未读");
  if (state === "claimed") return t("Claimed", "已认领");
  if (state === "read") return t("Read", "已读");
  if (state === "replied") return t("Replied", "已回复");
  if (state === "completed") return t("Completed", "已完成");
  if (state === "expired") return t("Expired", "已过期");
  return t("Rejected", "已拒绝");
}

export function stateTone(state: AgentMessage["state"]): PillTone {
  if (state === "held") return "orange";
  if (state === "replied" || state === "completed") return "green";
  if (state === "rejected" || state === "expired") return "red";
  if (state === "delivered" || state === "queued" || state === "claimed")
    return "blue";
  return "gray";
}

export function senderText(agent: string, t: Text): string {
  return agent === "user" ? t("You", "你") : agentVendorName(agent);
}

export function targetText(message: AgentMessage, t: Text): string {
  const names = recipientNames(message);
  if (names.kind === "user") return t("You", "你");
  if (names.kind === "broadcast") return t("All agents", "所有智能体");
  if (names.kind === "channel") {
    const first = names.values[0];
    return first
      ? `${t("Channel", "频道")} · ${agentVendorName(first)}`
      : t("Channel", "频道");
  }
  if (!names.values.length) return t("No recipient", "没有接收者");
  const first = agentVendorName(names.values[0]);
  if (names.values.length === 1) return first;
  return `${first} +${names.values.length - 1}`;
}

export function recipientText(
  target: NonNullable<AgentMessage["to"]>[number],
  t: Text,
): string {
  if (target.kind === "user") return t("You", "你");
  if (target.kind === "channel")
    return `${senderText(target.agent ?? target.value, t)} · ${t("channel", "频道")}`;
  if (target.kind === "broadcast")
    return target.agent
      ? agentVendorName(target.agent)
      : t("Everyone", "所有智能体");
  const agent = target.agent ?? target.value;
  const name = senderText(agent, t);
  if (target.session) return `${name} · ${target.session.slice(0, 8)}`;
  return name;
}
