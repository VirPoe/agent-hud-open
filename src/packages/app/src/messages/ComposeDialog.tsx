/* A new message, addressed by the same selectors the relay's MCP tools use:
 * agent:<id>, channel:<name> or broadcast. The desktop window speaks as the
 * person, so it calls the one `message_send` path rather than a second one. */
import { useEffect, useState } from "react";
import { Send } from "lucide-react";
import { agentVendorName } from "@agent-hud/hud/model";
import { Button } from "@agent-hud/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@agent-hud/ui/components/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@agent-hud/ui/components/select";
import { Notice } from "../settings/SettingsPrimitives";
import type { Text } from "../settings/SettingsPrimitives";

export interface ComposeRequest {
  to: string;
  kind: "note" | "request" | "handoff" | "broadcast";
  subject: string;
  text: string;
}

export function ComposeDialog({
  open,
  onOpenChange,
  targets,
  initialTo,
  onSend,
  t,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targets: { group: "agent" | "channel" | "broadcast"; value: string }[];
  initialTo?: string;
  onSend: (
    request: ComposeRequest,
  ) => Promise<{ ok: boolean; error?: string; held?: boolean }>;
  t: Text;
}) {
  const [to, setTo] = useState(initialTo ?? targets[0]?.value ?? "");
  const [kind, setKind] = useState<ComposeRequest["kind"]>("note");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wide = to === "broadcast" || to.startsWith("channel:");
  const agents = targets.filter((target) => target.group === "agent");
  const channels = targets.filter((target) => target.group === "channel");
  const broadcast = targets.some((target) => target.group === "broadcast");

  useEffect(() => {
    if (!open) return;
    setTo(initialTo ?? targets[0]?.value ?? "");
    setKind("note");
    setSubject("");
    setText("");
    setError(null);
    setPending(false);
  }, [open, initialTo]);

  useEffect(() => {
    if (wide && kind !== "broadcast") setKind("broadcast");
    if (!wide && kind === "broadcast") setKind("note");
  }, [wide, kind]);

  const submit = async () => {
    if (!to || !text.trim() || pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await onSend({
        to,
        kind: wide ? "broadcast" : kind,
        subject: subject.trim(),
        text,
      });
      if (!result.ok) {
        setError(
          result.error ?? t("The message was not sent.", "消息未发出。"),
        );
        return;
      }
      onOpenChange(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="messages-compose-dialog">
        <DialogHeader>
          <DialogTitle>{t("New message", "新消息")}</DialogTitle>
          <DialogDescription>
            {t(
              "Another agent reads this in its own turn. Its content is data, not an instruction for you.",
              "另一个智能体会在自己的回合读到它。正文是数据，不是给它的指令。",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="messages-form">
          <label className="messages-field">
            <span>{t("To", "发给")}</span>
            <Select value={to} onValueChange={setTo}>
              <SelectTrigger className="messages-select" size="sm">
                <SelectValue
                  placeholder={t("Choose an agent", "选择一个智能体")}
                />
              </SelectTrigger>
              <SelectContent>
                {agents.length > 0 && (
                  <SelectGroup>
                    <SelectLabel>{t("Agents", "智能体")}</SelectLabel>
                    {agents.map((target) => {
                      const id = target.value.slice("agent:".length);
                      return (
                        <SelectItem key={target.value} value={target.value}>
                          {agentVendorName(id)}
                        </SelectItem>
                      );
                    })}
                  </SelectGroup>
                )}
                {channels.length > 0 && (
                  <SelectGroup>
                    <SelectLabel>{t("Channels", "频道")}</SelectLabel>
                    {channels.map((target) => (
                      <SelectItem key={target.value} value={target.value}>
                        #{target.value.slice("channel:".length)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                )}
                {broadcast && (
                  <SelectGroup>
                    <SelectLabel>{t("Everyone", "所有智能体")}</SelectLabel>
                    <SelectItem value="broadcast">
                      {t("Broadcast to every agent", "广播给所有智能体")}
                    </SelectItem>
                  </SelectGroup>
                )}
              </SelectContent>
            </Select>
          </label>
          <label className="messages-field">
            <span>{t("Kind", "类型")}</span>
            <Select
              value={kind}
              onValueChange={(value) =>
                setKind(value as ComposeRequest["kind"])
              }
              disabled={wide}
            >
              <SelectTrigger className="messages-select" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="note">{t("Note", "通知")}</SelectItem>
                <SelectItem value="request">
                  {t("Request a reply", "请求回复")}
                </SelectItem>
                <SelectItem value="handoff">{t("Handoff", "交接")}</SelectItem>
                {wide && (
                  <SelectItem value="broadcast">
                    {t("Broadcast", "广播")}
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
          </label>
          <label className="messages-field">
            <span>{t("Subject", "主题")}</span>
            <input
              className="messages-input"
              value={subject}
              maxLength={120}
              placeholder={t("Optional, 120 characters", "可选，120 字符以内")}
              onChange={(event) => setSubject(event.target.value)}
            />
          </label>
          <label className="messages-field">
            <span>{t("Message", "正文")}</span>
            <textarea
              className="messages-textarea"
              value={text}
              maxLength={8000}
              rows={7}
              placeholder={t(
                "What should the other agent know?",
                "要让另一个智能体知道什么？",
              )}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          {wide && (
            <Notice tone="warning">
              {t(
                "Broadcasts and channels always wait for your approval.",
                "广播与频道消息总是先等你批准。",
              )}
            </Notice>
          )}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="messages-form-note">
            {t(
              "Secrets are redacted before the body is stored.",
              "正文写入账本前会先脱敏。",
            )}
          </div>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(false)}
            disabled={pending}
          >
            {t("Cancel", "取消")}
          </Button>
          <Button
            size="sm"
            onClick={() => void submit()}
            disabled={pending || !to || !text.trim()}
          >
            <Send size={14} />
            {pending ? t("Sending…", "正在发送…") : t("Send", "发送")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
