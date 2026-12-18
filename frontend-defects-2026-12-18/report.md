# 前端审计缺陷修复（第一轮 4 项）

- 基线：`agent-hud-open` main，提交 `8c87ca8`（上一轮验证基线）
- 分支状态：工作区未提交改动，patch 为 `git diff`（含新增文件）
- 范围：只改 `src/packages/app`（前端），未改协议、未改 Rust、未新增数据获取路径、未拆分大组件
- Node 实际版本：v22.23.4（沙箱），pnpm 11.22.0（corepack）

## 逐项改动

### 1. `GeneralPane` 保存中丢弃操作

**文件**：`src/packages/app/src/settings/GeneralPane.tsx`、新增 `src/packages/app/src/settings/save-queue.ts`

原实现 `if (pending) return;` 会把保存进行中触发的点击直接丢掉。现在改为一个明确的队列：

- 队列串行执行，同一时刻只有一个 `set_setting` 在途（保留原来“一次一个保存”的意图）；
- 等待中的改动按首次触碰顺序执行；
- **同一个设置**在等待期间被再次修改时只保留最后一个值（合并策略），避免连点写成串；
- 已在途的那个值一定会写入，之后写最后值（测试覆盖）；
- 失败仍按 key 报在对应卡片（`problem(keys)` 结构不变），一个失败不会阻塞后面的改动；
- 队列通过 `useState` 惰性创建一次，`action` 每次渲染是新函数，所以用 ref + effect 持有最新的 `action`，避免队列被重建导致等待中的改动丢失；
- 顺带移除 `launchAtLogin` 上 `pending` 的 `disabled`：队列已保证不丢，禁用反而会吞掉快速操作。

`SettingsPrimitives` 与 `use-hud-config` 的 reducer 结构未动。

**单测**：`src/packages/app/test/save-queue.test.ts`，4 例：保存中触发不丢、等待中同 key 只写最后值、失败后队列继续、在途 key 再次修改会补写。

### 2. `App.tsx` 渲染期写 `chinesePages`

**文件**：`src/packages/app/src/App.tsx`、新增 `src/packages/app/src/lib/page-titles.ts`

模块级 `chinesePages` 原本在 `AppContent` 渲染期间被 `for (...) chinesePages[page.id] = page.zh` 直接改写（跨渲染、跨窗口共享的副作用）。现在：

- 内置中文标题搬到 `lib/page-titles.ts`，保持私有；
- `chinesePageTitles(extensionPages)` 每次返回新 map，不触碰内置表；
- `AppContent` 里改为 `useMemo(() => chinesePageTitles(extensionPages), [extensionPages])`；
- `AppExtensionPage.zh` 复用导出的 `PageTitle` 类型（同一 `[string, string]` 形状）。

**单测**：`src/packages/app/test/page-titles.test.ts`，3 例：产品页加入、后一次派生不改前一次结果（即无渲染期副作用）、无中文副本时无新增。

### 3. Statistics 模型筛选 `aria-label` 未本地化

**文件**：`src/packages/app/src/Statistics.tsx#L762-L765`

`aria-label={`Include ${model.name} from ${model.provider}`}` 改为走页面已有的 `t()`：

```tsx
aria-label={t(
  `Include ${model.name} from ${model.provider}`,
  `包含 ${model.provider} 的 ${model.name}`,
)}
```

同页其它 `aria-label`（按智能体筛选、Token 统计等）已本地化，本次只补这一处。

### 4. `appDraft: Record<string, any>` 类型过宽

**文件**：`src/packages/app/src/lib/use-hud-config.ts`、`src/packages/app/src/App.tsx#L358`

按 Rust `hud/presentation.rs` 的 `clear_app_field` 映射（`appearance`、`matchScreen`、`showMenuBarIcon`、`botLogos`、`hover.{delayMs,collapseDelayMs,pressOptionToOpen,openAtTopEdge}`）新增：

```ts
export interface AppDraft {
  appearance?: AppSettings["appearance"];
  matchScreen?: boolean;
  showMenuBarIcon?: boolean;
  botLogos?: boolean;
  hover?: {
    delayMs?: number;
    collapseDelayMs?: number;
    pressOptionToOpen?: boolean;
    openAtTopEdge?: boolean;
  };
}
```

`PresentationState.appDraft` 与 `HUDConfigStore.appDraft` 都改为 `AppDraft | null`；`App.tsx` 的 `as Record<string, any> | null | undefined` 断言删除；`presentationStore` 里的 hover 合并改用局部 `hover` 常量以便收窄。运行时数据不变，只是类型边界收紧。

## 验证结果

| 命令 | 结果 |
| --- | --- |
| `pnpm run typecheck` | 通过（8 个 workspace 包全部完成） |
| `pnpm run test:ts` | 通过：107 tests / 107 pass / 0 fail（基线 100 + 新增 7） |
| `pnpm run build` | 通过（desktop + mcp，vite 构建成功） |
| `pnpm run check:packages` | 通过：8 packages import each other only by name |
| `pnpm run check:test-paths` | 通过：Test paths hold on every OS |
| `npx prettier --check "src/**/*.{ts,tsx,mjs,css}"` | 通过：All matched files use Prettier code style |

未执行、也不建议在沙箱执行：`cargo build -p agent-hud-engine`、Tauri 运行/手测、Playwright——沙箱缺 cc 链接器且无引擎二进制，浏览器 `vite dev` 的 `/__bridge` 会因 EngineClient 启动失败而不可用。

## 未做项（按要求留白）

- 未动 `packages/protocol`（快照契约改动另有人在建）。
- 未改任何 Rust 代码、未新增数据获取路径、未做组件拆分。
- 未改动 `SettingsPrimitives` 与 `use-hud-config` 的更新 reducer 结构。
- 未顺手修同类问题：`SubagentTimeline`、`SessionCharts` 等处仍有英文 `aria-label` 插值，但不在本轮 4 项之内。
- 未做 `GeneralPane` 保存中的视觉指示（原先也只有禁用，没有指示器），避免引入新的设计语言。
