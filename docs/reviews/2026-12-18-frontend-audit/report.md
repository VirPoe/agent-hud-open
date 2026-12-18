# agent-hud-open 前端存量改造 · 第一轮

日期：2026-12-18　范围：`src/packages/{app,hud,ui,protocol,engine-client,vite-config}`、`src/apps/desktop` 前端部分

## 1. 审计结论

### 组件结构

- 分层清晰，依赖方向正确：`protocol` 只放契约，`ui` 只放基础件与格式化，`hud` 只放 HUD 场景/面板/Bot，`app` 组装窗口，`engine-client` 是 Node 侧传输适配器。`check:packages` 可以继续作为边界闸门。
- 窗口按需懒加载（`App.tsx` 的 HUD / Statistics / Sessions / Settings），共用 `FormatProvider` 与 `PanelServicesProvider`，没有第二套数据获取路径；快照统一来自 `use-hud.ts` 的 `snapshot`/`refresh`。
- Settings 由 `SettingsPrimitives`（Section/Row/ToggleRow/Slide…）统一排版，页面不各自写样式，这一约束保持得很好。
- 需要后续拆分的体量热点：`SessionDetailView.tsx`(1756 行)、`HUDScene.tsx`(1070)、`QuotaSection.tsx`(1015)、`App.tsx`(960)、`Statistics.tsx`(965)。本轮不动，避免大范围回归。

### 状态管理

- 每个窗口一个采集 hook，带 `generation`/`sequence`/`revision` 守卫，避免过期响应覆盖新状态；`use-hud-config` 只有一个更新 reducer（`updateScreenHUDConfig`），符合“界面不改写别的屏幕布局”。
- 持久化只有 localStorage `agenthud.hud-config.v3` 一条路径，并有 v1/v2 迁移与旧前缀收养（`storage-keys.ts`）。
- 已记录、未在本轮修复的隐患：
  - `GeneralPane.save` 在 `pending` 时直接 `return`，快速连续切换两个开关会静默丢掉后一次操作（`settings/GeneralPane.tsx:35-49`）。
  - `App.tsx` 在渲染期间向模块级 `chinesePages` 写入扩展页文案（`App.tsx:303-304`），属渲染副作用。
  - 浏览器（非 Tauri）模式下 `setLayout`/`setSource`/`saveDraft` 等仍直接调用 `invoke`，Vite 预览里改布局/来源会失败；这是开发桥的缺口，不是产品数据路径，本轮不引入第二套写入逻辑。

### 类型安全

- 全仓 `strict`，没有 `as any` / `@ts-ignore`；协议集中在 `@agent-hud/protocol`。
- 唯一的弱类型点是 `appDraft: Record<string, any>`（`lib/use-hud-config.ts:26`、`App.tsx:365`）。建议下一轮按实际读取的字段收敛成 `AppDraft` 接口（`appearance`/`matchScreen`/`showMenuBarIcon`/`botLogos`/`hover.*`），不涉及 Rust 契约变更。
- 采集响应在 `use-sessions.ts`、`Statistics.tsx` 里有运行时形状校验，边界处理比一般前端项目稳。

## 2. 本轮改动

### 缺陷：面板顺序拖拽向下时错位 / 相邻向下拖拽无效

位置：Settings → Agents → In the panel，账户下的额度窗口行（支持拖拽，也有上下箭头）。

原实现（`PanelBlocks.tsx` 的 `onDrop`）：

```ts
const values = windowOrder.filter((key) => key !== from);
values.splice(values.indexOf(id), 0, from);
```

- 把第 1 行拖到第 2 行：移除 `from` 后目标索引前移，插回原位 —— **看起来完全没反应**。
- 把第 1 行拖到更后面的行：只会落到目标前一格，而不是目标所在的位置；向下拖的落点整体偏一格，与向上拖不对称。界面只在目标行上高亮（暗示“放到这一行”），没有插入线，因此行为与提示不一致。

### 修复

- 新增纯函数 `moveRowToTarget`：拖拽行占据目标行原来的位置；`order` 中未被当前账户显示的行保持原位；非法/原地放置原样返回。见 [panel-order.ts](file:///workspace/agent-hud-open-gpiojigq/src/packages/app/src/settings/agents/panel-order.ts)。
- `PanelBlocks` 的 `onDrop` 改用它，删除内联索引运算。见 [PanelBlocks.tsx](file:///workspace/agent-hud-open-gpiojigq/src/packages/app/src/settings/agents/PanelBlocks.tsx#L331-L340)。
- 新增 6 个单元测试覆盖：相邻向下、跨多行向下、向上、隐藏行保位、其他账户行保位、无效放置。见 [panel-order.test.ts](file:///workspace/agent-hud-open-gpiojigq/src/packages/app/test/panel-order.test.ts)。

影响面：仅 Agents 面板行拖拽的落点计算；不涉及协议、Rust、数据读取，也没有新增数据路径。上下箭头按钮仍走原有 `moveAmong`，行为不变。

## 3. 验证

### 已执行

| 检查 | 结果 |
| --- | --- |
| `node --test src/packages/app/test/panel-order.test.ts` | 6/6 通过 |
| `pnpm run test:ts` | 106/106 通过（改动前 100） |
| `pnpm run typecheck` | 8 个 workspace 包全部通过 |
| `pnpm run build` | desktop + mcp 构建成功（Vite 571ms） |
| `prettier --check`（改动文件） | 通过 |

未执行：`cargo check/test`、Tauri 开发模式手测。原因：当前沙箱没有 `cc` 链接器，`cargo build -p agent-hud-engine` 报 `linker cc not found`，Rust 侧无法编译，因此也就没有真实引擎快照。

### Vite 启动与截图

- 启动命令：`pnpm install` 后 `pnpm dev`
- 启动地址：`http://127.0.0.1:1420/`
- 该地址的前端可正常启动；实时数据需要 `target/debug/agent-hud-engine`，缺失时 `/__bridge` 按既有设计返回 503（“Build the Rust engine first”），页面显示不可用状态。
- 截图使用 Vite 开发服务器 + Playwright 临时路由 mock（脚本在 `/tmp`，**未进入仓库**，不构成产品数据路径），目的是检查真实组件在深色/浅色/中英文下的排版。截图见 [screenshots](file:///workspace/agent-hud-open-gpiojigq/docs/reviews/2026-12-18-frontend-audit/screenshots)。

页面观察（深色/浅色/中英文各一张）：Settings Display、General、Agents，Statistics Tokens，Statistics Sessions 均正常渲染；侧栏、卡片分栏、开关/滑杆、统计卡片与图表无明显溢出或对比度问题。

## 4. 下一轮建议（按收益排序）

1. 收敛 `appDraft` 类型，去掉唯一的两处 `any`。
2. `GeneralPane`/`AgentDetail` 的串行保存改为“保存中禁用控件”或串行队列，避免静默丢弃快速操作。
3. Statistics 模型筛选的辅助文本 `Include {model} from {provider}` 仍是硬编码英文，需随界面语言切换（`Statistics.tsx:762`）。
4. 拆分 `SessionDetailView`、`QuotaSection` 的展示子块，为后续移植/对照 Swift 行为降低回归面。

## 5. 产物

- 代码补丁：[change.patch](file:///workspace/agent-hud-open-gpiojigq/docs/reviews/2026-12-18-frontend-audit/change.patch)
- 本报告：[report.md](file:///workspace/agent-hud-open-gpiojigq/docs/reviews/2026-12-18-frontend-audit/report.md)
- 截图目录：[screenshots](file:///workspace/agent-hud-open-gpiojigq/docs/reviews/2026-12-18-frontend-audit/screenshots)
