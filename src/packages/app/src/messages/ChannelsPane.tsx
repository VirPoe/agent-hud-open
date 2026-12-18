/* Channels are declared in settings and mirrored into the ledger's channel
 * table; this pane is that declaration's entry, and a shortcut to message one.
 * No channel is created anywhere else. */
import { useCallback, useEffect, useState } from "react";
import { Hash, Plus, Send, Trash2 } from "lucide-react";
import type { NativeMethod, Snapshot } from "@agent-hud/protocol";
import { agentVendorName } from "@agent-hud/hud/model";
import { BotMark } from "@agent-hud/hud/BotMark";
import { Button } from "@agent-hud/ui/components/button";
import { Notice } from "../settings/SettingsPrimitives";
import type { Text } from "../settings/SettingsPrimitives";
import { channelNames, enabledAgents } from "./message-model";

interface Channel {
  name: string;
  agents: string[];
}

const channelName = /^[A-Za-z0-9._-]{1,64}$/;

export function ChannelsPane({
  snapshot,
  action,
  active,
  revision,
  t,
  onCompose,
}: {
  snapshot: Snapshot;
  action: (
    method: NativeMethod,
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
  active: boolean;
  revision: number;
  t: Text;
  onCompose: (to: string) => void;
}) {
  const configured = snapshot.settings.agentMessageChannels ?? {};
  const [channels, setChannels] = useState<Channel[]>(() =>
    channelNames(snapshot).map((name) => ({
      name,
      agents: configured[name] ?? [],
    })),
  );
  const [name, setName] = useState("");
  const [subscribers, setSubscribers] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agents = enabledAgents(snapshot);
  const broadcast = snapshot.settings.agentMessagesBroadcast === true;

  const read = useCallback(async () => {
    // Settings are the declaration; the ledger keeps a copy plus any channel
    // that older messages named. Only declared channels are editable here.
    const declared = snapshot.settings.agentMessageChannels ?? {};
    const merged = new Map<string, string[]>(
      Object.entries(declared).map(([key, value]) => [key, [...value]]),
    );
    try {
      const answer = (await action("message_channels", {})) as {
        channels?: Channel[];
      };
      for (const channel of answer.channels ?? [])
        if (merged.has(channel.name))
          merged.set(channel.name, [...channel.agents]);
    } catch {
      // The settings remain the declared source when the ledger cannot answer.
    }
    setChannels(
      [...merged].map(([name, agents]) => ({ name, agents: [...agents] })),
    );
  }, [action, snapshot.settings.agentMessageChannels]);

  useEffect(() => {
    if (!active) return;
    void read();
  }, [active, read, revision]);

  const write = async (next: Record<string, string[]>) => {
    setSaving(true);
    setError(null);
    try {
      await action("set_setting", {
        key: "agentMessageChannels",
        value: next,
      });
      setChannels(
        Object.entries(next).map(([key, value]) => ({
          name: key,
          agents: [...value],
        })),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  const record = (list: Channel[]) =>
    Object.fromEntries(list.map((channel) => [channel.name, channel.agents]));

  const add = () => {
    const trimmed = name.trim();
    setError(null);
    if (!channelName.test(trimmed)) {
      setError(
        t(
          "Use letters, numbers, dots, dashes or underscores (64 at most).",
          "频道名只能用字母、数字、点、短横线或下划线，最多 64 个字符。",
        ),
      );
      return;
    }
    if (channels.some((channel) => channel.name === trimmed)) {
      setError(t("That channel already exists.", "这个频道已经存在。"));
      return;
    }
    if (!subscribers.length) {
      setError(t("Choose at least one agent.", "至少选择一个智能体。"));
      return;
    }
    const next = [...channels, { name: trimmed, agents: subscribers }];
    setChannels(next);
    setName("");
    setSubscribers([]);
    void write(record(next));
  };

  const remove = (channel: Channel) => {
    const next = channels.filter((item) => item.name !== channel.name);
    setChannels(next);
    void write(record(next));
  };

  return (
    <div className="messages-channels">
      <div className="messages-channels-head">
        <div>
          <h3>{t("Channels", "频道")}</h3>
          <p>
            {t(
              "A channel is a named list of agents. A message to one waits for your approval.",
              "频道是一份有名字的智能体清单；发给频道的消息会先等你批准。",
            )}
          </p>
        </div>
        <span className="messages-muted">
          {t(
            `${channels.length} channel${channels.length === 1 ? "" : "s"}`,
            `${channels.length} 个频道`,
          )}
        </span>
      </div>
      {!broadcast && (
        <Notice tone="warning">
          {t(
            "Broadcasts and channels are off. Turn them on above before messaging a channel.",
            "广播与频道已关闭。先在上方打开，才能向频道发消息。",
          )}
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {channels.length === 0 ? (
        <div className="messages-empty is-compact">
          <Hash size={22} />
          <strong>{t("No channels yet", "还没有频道")}</strong>
          <span>
            {t(
              "Name a group of agents below, then send to it like an address.",
              "在下方为一组智能体起名，之后就能像地址一样发给它。",
            )}
          </span>
        </div>
      ) : (
        <div className="messages-channel-list">
          {channels.map((channel) => (
            <div className="messages-channel" key={channel.name}>
              <div className="messages-channel-title">
                <Hash size={15} />
                <strong>{channel.name}</strong>
                <span className="messages-muted">
                  {t(
                    `${channel.agents.length} subscriber${channel.agents.length === 1 ? "" : "s"}`,
                    `${channel.agents.length} 个订阅者`,
                  )}
                </span>
              </div>
              <div className="messages-channel-agents">
                {channel.agents.map((agent) => (
                  <span className="messages-agent-chip" key={agent}>
                    <BotMark source={agent} size={16} state="idle" />
                    {agentVendorName(agent)}
                  </span>
                ))}
              </div>
              <div className="messages-channel-actions">
                <Button
                  variant="outline"
                  size="xs"
                  disabled={!broadcast || saving}
                  onClick={() => onCompose(`channel:${channel.name}`)}
                >
                  <Send size={12} />
                  {t("Message", "发消息")}
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(
                    `Remove ${channel.name}`,
                    `删除 ${channel.name}`,
                  )}
                  title={t("Remove channel", "删除频道")}
                  disabled={saving}
                  onClick={() => remove(channel)}
                >
                  <Trash2 size={13} />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="messages-channel-add">
        <div className="messages-channel-add-title">
          <Plus size={14} />
          <strong>{t("Add a channel", "添加频道")}</strong>
        </div>
        <label className="messages-field">
          <span>{t("Name", "名称")}</span>
          <input
            className="messages-input"
            value={name}
            maxLength={64}
            placeholder="repo-agent-hud"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <div className="messages-field">
          <span>{t("Subscribers", "订阅者")}</span>
          <div className="messages-agent-picks">
            {agents.map((agent) => {
              const chosen = subscribers.includes(agent);
              return (
                <button
                  key={agent}
                  type="button"
                  className={`messages-agent-pick${chosen ? " is-chosen" : ""}`}
                  aria-pressed={chosen}
                  onClick={() =>
                    setSubscribers((current) =>
                      chosen
                        ? current.filter((item) => item !== agent)
                        : [...current, agent],
                    )
                  }
                >
                  <BotMark source={agent} size={16} state="idle" />
                  {agentVendorName(agent)}
                </button>
              );
            })}
          </div>
        </div>
        <div className="messages-channel-add-actions">
          <Button
            size="sm"
            disabled={saving || !name.trim() || !subscribers.length}
            onClick={add}
          >
            <Plus size={14} />
            {t("Add channel", "添加频道")}
          </Button>
        </div>
      </div>
    </div>
  );
}
