/* Settings → Agent plugins: the cross-Agent message switch, its broadcast and
 * pause gates, and the channels a broadcast may name. The switch shares the
 * local tool channel with "Let agents arrange the HUD", so it stays unavailable
 * until that one is on. */
import { useEffect, useState } from "react";
import type { NativeMethod, Snapshot } from "@agent-hud/protocol";
import {
  LinkButton,
  Notice,
  Row,
  Section,
  SmallButton,
  ToggleRow,
  type Text,
} from "./SettingsPrimitives";
import { TextInput } from "./SettingsFields";

type Action = (
  method: NativeMethod,
  params?: Record<string, unknown>,
) => Promise<unknown>;

interface ChannelRow {
  name: string;
  agents: string;
}

const channelsOf = (
  value: Record<string, string[]> | undefined,
): ChannelRow[] =>
  Object.entries(value ?? {}).map(([name, agents]) => ({
    name,
    agents: agents.join(", "),
  }));

const toSetting = (rows: ChannelRow[]) =>
  Object.fromEntries(
    rows
      .map((row) => [
        row.name.trim(),
        row.agents
          .split(/[,，\s]+/)
          .map((agent) => agent.trim())
          .filter(Boolean),
      ])
      .filter(([name, agents]) => name && (agents as string[]).length > 0),
  ) as Record<string, string[]>;

export function AgentMessagesSettings({
  snapshot,
  action,
  t,
}: {
  snapshot: Snapshot;
  action: Action;
  t: Text;
}) {
  const settings = snapshot.settings;
  const hudTools = Boolean(settings.hudTools);
  const on = Boolean(settings.agentMessages);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<ChannelRow[]>(() =>
    channelsOf(settings.agentMessageChannels),
  );
  const [saved, setSaved] = useState(() =>
    JSON.stringify(channelsOf(settings.agentMessageChannels)),
  );
  useEffect(() => {
    const next = channelsOf(settings.agentMessageChannels);
    setRows(next);
    setSaved(JSON.stringify(next));
  }, [settings.agentMessageChannels]);
  const dirty = JSON.stringify(rows) !== saved;
  const channels = toSetting(rows);

  async function set(key: string, value: unknown) {
    setPending(key);
    setError(null);
    try {
      await action("set_setting", { key, value });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(null);
    }
  }

  return (
    <Section
      title={t("Agent messages", "智能体消息")}
      subtitle={t(
        "Agents may leave each other notes, requests and handoffs; held messages wait for you.",
        "智能体之间可以留言、请求与交接；需要你批准的消息会停住。",
      )}
    >
      {!hudTools && (
        <Notice tone="info">
          {t(
            "Turn on “Let agents arrange the HUD” first; both use the same local tool channel.",
            "请先打开“允许智能体调整 HUD”；两者使用同一条本地工具通道。",
          )}
        </Notice>
      )}
      <ToggleRow
        title={t("Allow agent messages", "允许智能体消息")}
        subtitle={t(
          "Off by default. Held messages still count on the HUD until you approve them.",
          "默认关闭。待批准消息仍会显示在 HUD，直到你处理。",
        )}
        checked={on}
        disabled={!hudTools || pending === "agentMessages"}
        reason={t(
          "Turn on “Let agents arrange the HUD” first",
          "请先打开“允许智能体调整 HUD”",
        )}
        change={(value) => void set("agentMessages", value)}
      />
      <ToggleRow
        title={t("Allow broadcasts and channels", "允许广播与频道")}
        subtitle={t(
          "A broadcast reaches a named channel's agents; first contact and every broadcast are held.",
          "广播会发给频道内所有智能体；首次联系与广播都会先停住等你批准。",
        )}
        checked={Boolean(settings.agentMessagesBroadcast)}
        disabled={!hudTools || !on || pending === "agentMessagesBroadcast"}
        reason={t("Turn on agent messages first", "请先打开智能体消息")}
        change={(value) => void set("agentMessagesBroadcast", value)}
      />
      <ToggleRow
        title={t("Pause delivery", "暂停投递")}
        subtitle={t(
          "New messages wait for you until delivery resumes.",
          "新消息会停住，直到你恢复投递。",
        )}
        checked={Boolean(settings.agentMessagesPaused)}
        disabled={!hudTools || !on || pending === "agentMessagesPaused"}
        reason={t("Turn on agent messages first", "请先打开智能体消息")}
        change={(value) => void set("agentMessagesPaused", value)}
      />
      <Row
        title={t("Channels", "频道")}
        subtitle={t(
          "A name and the agents a broadcast to that channel reaches.",
          "频道名称，以及广播会送达的智能体。",
        )}
        below={
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {rows.map((row, index) => (
              <div
                key={index}
                style={{ display: "flex", alignItems: "center", gap: 6 }}
              >
                <TextInput
                  label={t("Channel name", "频道名称")}
                  value={row.name}
                  disabled={!on}
                  width={120}
                  change={(value) =>
                    setRows((previous) =>
                      previous.map((item, at) =>
                        at === index ? { ...item, name: value } : item,
                      ),
                    )
                  }
                  placeholder="repo"
                />
                <TextInput
                  label={t("Channel agents", "频道智能体")}
                  value={row.agents}
                  disabled={!on}
                  width={220}
                  change={(value) =>
                    setRows((previous) =>
                      previous.map((item, at) =>
                        at === index ? { ...item, agents: value } : item,
                      ),
                    )
                  }
                  placeholder="claude, codex"
                />
                <LinkButton
                  tone="destructive"
                  disabled={!on}
                  onClick={() =>
                    setRows((previous) =>
                      previous.filter((_, at) => at !== index),
                    )
                  }
                >
                  {t("Remove", "移除")}
                </LinkButton>
              </div>
            ))}
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <SmallButton
                disabled={!on}
                onClick={() =>
                  setRows((previous) => [...previous, { name: "", agents: "" }])
                }
              >
                {t("Add channel", "添加频道")}
              </SmallButton>
              {dirty && (
                <SmallButton
                  variant="default"
                  disabled={!on || pending === "agentMessageChannels"}
                  onClick={async () => {
                    await set("agentMessageChannels", channels);
                    setSaved(JSON.stringify(rows));
                  }}
                >
                  {t("Save channels", "保存频道")}
                </SmallButton>
              )}
            </div>
          </div>
        }
      />
      {error && <Notice tone="error">{error}</Notice>}
    </Section>
  );
}
