/** A page's Chinese title and description, as Settings writes them. */
export type PageTitle = [string, string];
const builtinChinesePages: Record<string, PageTitle> = {
  general: ["通用", "外观、语言与启动。"],
  display: ["显示", "每块屏幕上的 HUD 和它的面板。"],
  agents: ["智能体", "Agent HUD 关注哪些智能体，以及它们的账户。"],
  "agent-plugins": ["智能体插件", "Agent HUD 为这台电脑上的智能体添加的功能。"],
  relays: ["中转站", "智能体经过的中转站。"],
  prices: ["价格", "每个模型的价格，不对时可以自己改。"],
  "local-network": ["局域网", "与已配对的手机共享额度和 token 用量。"],
  updates: ["更新", "Agent HUD 的更新与 Beta 版本。"],
};
/** The built-in titles with a product build's own, in a fresh map: deriving
 * them never changes another render's copy. */
export function chinesePageTitles(
  pages: { id: string; zh?: PageTitle }[],
): Record<string, PageTitle> {
  const titles: Record<string, PageTitle> = { ...builtinChinesePages };
  for (const page of pages) if (page.zh) titles[page.id] = page.zh;
  return titles;
}
