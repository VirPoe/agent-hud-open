// Agent tools: the app-wide switches for what agents may do with Agent HUD's
// tools. Open's is arranging the HUD; a product build adds its own groups.
import { Fragment } from "react";
import type { Snapshot } from "@agent-hud/protocol";
import { Section, type Text } from "../SettingsPrimitives";
import { ToolSwitchRow } from "./rows";
import type { AgentPluginContext, AgentPluginItem } from "./types";
import type { AgentMessages, HudTools } from "./use-status";

export function ToolsSection({
  tools,
  messages,
  groups,
  snapshot,
  request,
  active,
  t,
}: {
  tools: HudTools;
  messages: AgentMessages;
  groups: AgentPluginItem[];
  snapshot: Snapshot;
  request: AgentPluginContext["request"];
  active: boolean;
  t: Text;
}) {
  const { unavailable, problem } = tools.state;
  return (
    <Section title={t("Agent tools", "智能体工具")}>
      <ToolSwitchRow
        title={t("Let agents arrange the HUD", "允许智能体调整 HUD")}
        description={t(
          "Changes stay drafts until you save them in the panel.",
          "改动先是草稿，在面板里保存后才生效。",
        )}
        checked={tools.on}
        pending={tools.pending}
        unavailable={unavailable ? t(...unavailable) : null}
        error={tools.error ?? (problem ? t(...problem) : null)}
        onChange={(value) => void tools.set(value)}
      />
      <ToolSwitchRow
        title={t("Let agents message each other", "允许智能体互相发消息")}
        description={t(
          "A pull-based inbox in the same ledger. A first contact, every broadcast and every paused message waits for your approval.",
          "同一本账本里的拉取式收件箱。首次联系、所有广播与暂停期间的消息都会先等你批准。",
        )}
        checked={messages.on}
        pending={messages.pending}
        unavailable={
          messages.unavailable ? t(...messages.unavailable) : null
        }
        error={messages.error}
        onChange={(value) => void messages.set(value)}
      />
      {groups.map((item) => (
        <Fragment key={item.id}>
          {item.render({
            snapshot,
            request,
            active,
            clientFound: null,
            plugin: { installed: null },
          })}
        </Fragment>
      ))}
    </Section>
  );
}
