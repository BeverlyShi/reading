# Agent 锚点与边缘停靠 — 实现方案（agent-anchor-dock）

参考实现：`prototypes/agent-anchor-dock-demo/index.html`（332 行，可直接在浏览器跑）。
**原型里的几何与交互逻辑照抄，不要重新发明**；本文只讲怎么落到真实代码里。

## 要解决的问题

线上现状（`GlobalAgentLauncher` + `GlobalAgentDock` + `useDraggable`）：

- 球的位置和面板的位置是**两份互不相干的会话内 state**（各自一个 `useDraggable`），刷新都丢。
  关掉面板后球回右下角默认位——球和面板之间没有位置上的连续性。
- 面板永远是右侧浮层，只能盖在正文上，没有「吸附成侧栏、正文真实让位」这条通道。

目标：**一份锚点状态**同时决定球和面板在哪；新增左右边缘吸附成侧栏。

## 范围边界（重要）

只改「悬浮球 + agent 面板外壳」的交互与几何。**不要动**：

- `ChatPanel` 的内容区、`useChatPanel` / `useChatStream` / 任何对话链路
- 面板内容常驻挂载语义（关闭只是隐藏，跑着的一轮问答不能丢）
- 各页面组件内部结构（App.tsx 只允许加一层包裹 div，见「正文让位」）

## 一、状态：`src/stores/agentShellStore.ts`

新增锚点（球心坐标 / 停靠侧二选一，判别联合）：

```ts
export type AgentAnchor =
  | { mode: 'float'; x: number; y: number }   // x,y = 球心视口坐标
  | { mode: 'dock'; side: 'left' | 'right' };
```

store 增字段与 action：

- `anchor: AgentAnchor` — 默认 `float`，x/y 落在右下角（对齐现有 `right-6 bottom-6` 的观感）
- `setAnchor(a: AgentAnchor)` — 拖动过程中高频调用
- `dockTo(side)` — 置 `{mode:'dock', side}` **并同时 `open: true`**（吸附即展开，原型 `onUp`）
- `undock(x, y)` — 回 `float`，坐标由调用方按当前面板 rect 给
- 持久化：`anchor` 写 `localStorage['agent.anchor']`，读取时容错（解析失败/字段不对 → 用默认值），
  参照 `src/pages/AgentLabPage/systemPrompt.ts` 里的容错读法。**`open` 不持久化**，保持现状
  （刷新后面板是关着的）。
- `width` 不进 store：继续由 `GlobalAgentDock` 用 `ws_agent_width`（`getPanelWidthByKey` /
  `savePanelWidthByKey`）持久化，float 与 dock **共用这一个宽度**。

## 二、几何：新文件 `src/components/ChatPanel/anchorGeometry.ts`

纯函数、零 DOM 依赖（视口尺寸当参数传入），便于单测。逻辑照抄原型：

- `floatRect(anchor, width, vw, vh)` → `{ left, top, width, height, transformOrigin }`
  - 高度 `Math.min(FLOAT_H, vh - MARGIN*2)`
  - 左半屏向右长、右半屏向左长；上半屏向下长、下半屏向上长（原型 `floatRect()` 的 left/top 推导）
  - 最后 clamp 回视口（留 `MARGIN`）
  - `transformOrigin` = 球所在的那个角（`'top left'` / `'bottom right'` …），面板从球那儿长出来
- `snapSide(clientX, vw)` → `'left' | 'right' | null`
  - 边缘带 `SNAP = 56`；`vw < DOCK_MIN_VW(640)` 一律返回 `null`（窄屏不给停靠）
- `parkedBallPos(side, vw, vh)` → dock 且面板关着时，球停在该侧边缘垂直居中的位置
- `clampBall(x, y, vw, vh)` → 球心夹回视口

常量（`BALL=56, FLOAT_H=480, MARGIN=12, SNAP=56, DRAG_THRESHOLD=8`）就放这个文件里导出。

## 三、悬浮球：`GlobalAgentLauncher.tsx`

- 位置来源换成 store：`float` 时用 `anchor.x/y - BALL/2`；`dock` 时用 `parkedBallPos`。
  不再依赖 `useDraggable` 的内部 `pos`。
- 拖动：可以继续用 `useDraggable`，但要把位移**回写 store**；如果 hook 接不住（它的 `pos` 是内部
  state），就在 Launcher 里直接写一份 mousedown/mousemove/mouseup（照抄原型 `onMove`/`onUp`）。
  两条硬约束不能丢：
  1. **8px 阈值**——不到阈值不算拖动，`onClick` 的开合语义不被吞掉（现有 `wasDragged()` 那条）；
  2. 挂到 window 的 listener 身份必须恒定（见 `useDraggable` 文件头那个坑）。
- 拖动中 `snapSide(e.clientX, innerWidth)` 非空 → 显示**吸附幽灵栏**预览（原型 `.ghost`：虚线框 +
  「松手停靠为侧栏」），松手 → `dockTo(side)`。
- 可见性规则（**绝不能出现「没有任何入口」的状态**）：
  - `float` + open → 球淡出（现状）
  - `dock` + open → 球隐藏（面板本身就是入口）
  - `dock` + 关闭 → 球**停在该侧边缘**，再点即以侧栏形态展开

幽灵栏建议单独一个小组件或就放在 Launcher 里渲染（fixed，z 在面板之下、正文之上）。

## 四、面板：`GlobalAgentDock.tsx`

- `float` 形态：几何全部来自 `floatRect(anchor, width, ...)`——内联 left/top/width/height +
  `transformOrigin`。删掉现有「默认 `right-5 top-[56px] bottom-5`，拖过之后 pos 接管」那套分叉。
  开合动画沿用现有 opacity/transform 口径（注意别和 `transformOrigin` 打架）。
- `dock` 形态：`top:0; bottom:0`，贴该侧视口边缘（`left:0` 或 `right:0`），去圆角去阴影，
  只在朝正文那一侧留 1px 边框。
- 拖标题栏（`onHeaderMouseDown`）：**dock 态按下先转 float**（坐标取当前面板 rect：
  `x = rect.left + rect.width/2, y = rect.top + BALL`，见原型 `phead` 的 mousedown），
  然后照常拖；拖进边缘带同样能吸附回去。
- 拖宽手柄（`ResizeHandle`）：dock 态按停靠侧翻边——左停靠手柄在面板**右**沿，右停靠在左沿。
  拖宽时正文实时回流（下节）。float 态维持现有行为。
- 外部点击关闭：**dock 态不做**（侧栏是常驻布局的一部分，点正文不该把它收起）。float 态保留现有
  全套让位条件（决策卡挂起 / Dialog 开着 / 拖拽进行中 / 点在面板内 / 点在 `[data-agent-trigger]` 上）。
  Esc 关闭两种形态都保留。
- 标题栏加「还原悬浮球」按钮，**仅 dock 态显示**（`ChatPanel` 加一个可选 prop，如
  `onUndock?: () => void`，有值才渲染那颗按钮，放在 Pin 左边）；点了调 `undock()`。
- 窄屏：现有 `<560px` 贴边全宽降级保留；停靠门槛是 `<640px` 不给 dock。resize 时若已在 dock
  且视口掉到 640 以下 → 强制回 float（原型 `resize` 分支）。

## 五、正文让位（`--agent-dock-l` / `--agent-dock-r`）

原型用两个 CSS 变量挤压顶栏与内容区。真实 app 里各页面都是正常流（`h-screen` / `h-full`，
没有 root 级 `fixed inset-0`），所以做法是：

1. `App.tsx`：把三处页面内容（`isTabbed` 那个 div、`view.page === 'reader'` 的 `FullReader`、
   `canvasWorkspace` 的 `CanvasWorkspacePage`）**包一层** `<div className="agent-dock-inset">`。
   `GlobalAgentDock` / `GlobalAgentLauncher` / `Toaster` / dev 组件**留在外面**（它们是 fixed，
   不该被 padding 影响）。
2. `App.css` 加：
   ```css
   .agent-dock-inset {
     padding-left: var(--agent-dock-l, 0px);
     padding-right: var(--agent-dock-r, 0px);
     transition: padding-left .22s, padding-right .22s;
   }
   ```
3. `GlobalAgentDock` 在 effect 里按 `anchor` + `open` + `width` 写
   `document.documentElement.style.setProperty('--agent-dock-l' | '-r', ...)`；
   float 或关闭时归零；组件卸载时清零（自愈，绝不把正文永久挤窄）。

这样左停靠时左导航栏（52px，在 wrapper 内）会被 padding 自然推开，面板可以直接贴 `left:0`——
不需要原型里那套 `RAIL` 偏移。

已知边界，不必处理：`FullscreenOverlay` 的 `cover === 'window'` 分支是 fixed，会忽略这层
padding（它是页面内的全屏子浮层，本来就是「盖住一切」的语义）。

## 六、测试

- `anchorGeometry.ts` 纯函数单测：`floatRect` 四个象限的翻转与 clamp、`transformOrigin`、
  `snapSide` 的边缘带与窄屏 null、`parkedBallPos`、`clampBall`。
- `src/stores/__tests__/agentShellStore.test.ts` 补：`dockTo` 同时置 open、`undock` 回 float、
  anchor 的 localStorage 读写与坏数据容错。测试口径照现有那个文件（不依赖 `.env`、不依赖本机状态）。

## 七、验收门禁

在 worktree 内跑，必须都绿：

```
pnpm tsc --noEmit
pnpm test
```

不要 commit、不要 push、不要开 PR——留在工作区等人肉验收（`pnpm sw agent-anchor-dock`）。
