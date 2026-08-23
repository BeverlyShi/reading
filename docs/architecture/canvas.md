# 研究画布（ConversationCanvas）

> **最后核实：2026-08-23（老画布系统整体退役，画布只剩写作卡片）** · 「岛 island → 簇 cluster
> → 节点 node → 大纲 → 文章产出物」那一整套已从代码里整体删除：`canvasStore` 全组切片、提炼 /
> 落位 / 关系 / 分岛 / 去重服务、结论卡 / 群岛 / 树形干支 / 大纲 rail / 产出物叠加层等组件、
> agent 的 `read_outline`/`submit_canvas_change_plan`/`write_article` 三件工具，一并清退。
> 历史实现见 git（`main..canvas-purge` 的三批清退提交），本文只写现状，不再保留逐次核实的
> 历史记录段——那些段落讲的全是已经不存在的东西，留着只会误导。

## 定位

研究主题画布 = **写作卡片的自由画布**。一张卡片是一个子主题的一篇短文（固定 380×460，内部是
Notion 式文档流），双击空白就地开写。画布只负责摆放、缩放、增删，没有边、没有分组框、没有详情页，
也没有任何「AI 自动成图 / 自动分组 / 自动落位」的机制——内容一律由用户自己写，或从组件库插方块。

入口在 `CanvasWorkspacePage`（`AppView='canvasWorkspace'`，project 或 book 镜头），以
`<ConversationCanvas scope readingPanelWidth />` 挂在右栏。

## 在哪里

`src/components/ConversationCanvas/`，共 11 个文件（含 `hooks/` 一个）：

| 文件 | 职责 |
|---|---|
| `index.tsx`（25 行） | 对外导出 + `ReactFlowProvider` 外壳；用 `scope.kind:scope.id` 作 key，切范围时整树重挂丢弃上一范围的视图态。外层再包一层 ErrorBoundary |
| `CanvasInner.tsx`（233 行） | 唯一的编排组件：从 `canvasCardStore` 取卡片 → 装配 RF 节点 → 接住双击建卡 / 拖动落库 / 删卡确认 / 空态四件事；内层再包一层 ErrorBoundary 紧贴 ReactFlow |
| `CanvasErrorBoundary.tsx`（69 行） | class 组件错误边界：`componentDidCatch` 记日志，fallback 是居中卡片 + 「重新加载」按钮（重置状态触发重渲）。两层挂载（index 外壳 + 紧贴 ReactFlow） |
| `CanvasZoomPill.tsx`（48 行） | 左下竖向视图药丸：放大 / 缩小 / 适应屏幕（BEV-226，替 RF 自带 Controls），颜色全取 `--canvas-*` |
| `WritingCardNode.tsx`（340 行） | 写作卡片本体：TipTap 编辑器 + 静止/编辑两态 + 卡头标题与删除入口 + 防抖落库 + `/` 菜单与组件方块的宿主。导出 `WRITING_CARD_WIDTH/HEIGHT`（380/460） |
| `SlashMenu.tsx`（246 行） | `/` 方块菜单三合一：`SLASH_ITEMS`（九种基本方块）、`createSlashMenuExtension`（基于 `@tiptap/suggestion` 的扩展）、`SlashMenu` 浮层（portal 到 body 按屏幕坐标 fixed 定位） |
| `CompBlockNode.tsx`（182 行） | 卡片里的组件方块：atom 块级 TipTap 节点，NodeView 渲沙箱 iframe（`sandbox="allow-scripts"` + `srcdoc`），hover 出「编辑数据 / 删除」工具条 |
| `ComponentLibraryPanel.tsx`（170 行） | 组件库面板（Dialog）+ 具名导出 `ComponentLibraryEntry`（画布右上工具行那颗按钮）：粘贴代码 → 解析预览 → 入库 → 左栏列表增删 |
| `ComponentDataForm.tsx`（74 行） | 组件方块的数据表单（Dialog）：按说明书 `fields` 弹一张表单手填，插入前填一次、事后还能改 |
| `constants.ts`（10 行） / `types.ts`（11 行） | `NODE_TYPES` 只有 `writingCard` 一项 · `ConversationCanvasProps` 只有 `scope` + `readingPanelWidth` |
| `hooks/useReadingPanelCompensation.ts`（41 行） | BEV-211 翻书不晃：阅读栏宽度一变，按容器宽度变化量反向平移视口，把内容钉在原地 |
| `canvas.css`（393 行） | 画布专属样式：节点位移过渡（`.canvas-dragging` 时全关）、`.writing-card*` 卡片外观与两态、TipTap 内容排版（scoped 到卡内，不引 typography 插件）、`.comp-block*` 方块与工具条 |

状态与落库：

| 文件 | 职责 |
|---|---|
| `src/stores/canvasCardStore.ts`（87 行） | 卡片内存层：`cards` / `loadedScopeKey`（防切范围串场）/ `pendingEditCardId`（新建卡挂载即进编辑的一次性信号）；`loadCards` 用模块级 `loadSeq` 保证只有最后一次发起的加载能写回 |
| `src/stores/componentLibraryStore.ts`（50 行） | 组件库内存层：全局不分 scope，模块级 `inflight` 把多入口的并发加载合并成一次读库 |
| `src/services/canvas/cardDocs.ts`（110 行） | `canvas_cards`（v83）读写：list / create / **内容与位置分两个 UPDATE** / delete |
| `src/services/canvas/componentManifest.ts`（112 行） | 组件代码契约的三件纯计算：`parseComponent` 解析说明书、`defaultsOf` 取默认值、`buildComponentSrcdoc` 拼沙箱文档。不碰库不碰 DOM，面板 / 方块 / 测试共用一份口径 |
| `src/services/canvas/componentLibrary.ts`（95 行） | `canvas_components`（v84）读写；入库前先过 `parseComponent`，坏代码在门口挡下 |
| `src/services/canvas/componentSample.ts`（55 行） | 组件库面板「填入样例」的内容，同时是解析器测试的正例输入 |
| `src/services/canvas/dbUtil.ts`（48 行） | 落库基础设施：`SCOPE_COL` 运行时列名白名单、`execWithRetry`（SQLITE_BUSY 退避重试 + CHECK 违例转友好错误）、`assertExactlyOneAnchor` |
| `src/services/canvas/types.ts`（13 行） | `CanvasScope` / `ScopeKind` / `scopeKey` |
| `src/services/canvasService.ts`（16 行） | barrel，只做再导出，保持历史 import 路径 `./canvasService` 不变 |

跨面板信号不再走画布：对话里点引用跳原文由独立的 `src/stores/citationJumpStore.ts` 承担
（原 `canvasStore` 的 pending 信号族随 store 一起删除）。

## 数据模型

画布不再有层级——**一个 scope 下就是一排平铺的卡片**，卡片之间没有任何关系。

**`canvas_cards`（v83）** — 一张卡：

| 列 | 说明 |
|---|---|
| `id` | UUID |
| `scope_kind` / `scope_id` | 与 `CanvasScope` 同口径（`'book' \| 'project'`）。刻意**不拆成 `book_id`/`project_id` 走 CHECK 锚点**：卡片层不参与簇/节点那套多态锚点不变量，两列一个联合索引就够读 |
| `x` / `y` | 画布坐标（REAL）。拖动松手单独写这两列 |
| `title` | 卡头标题，单独成列而不塞进文档：列表 / 检索要能单独读到它，不该为拿一个标题去解析整份文档 |
| `doc_json` | TipTap `editor.getJSON()` 的序列化原文，**事实源**。服务层只搬运不解析——文档结构属于编辑器 |
| `created_at` / `updated_at` | 列表按 `created_at` 升序 |

`title` 与 `doc_json` 均 `NOT NULL DEFAULT ''`，空串即「还没写」，读取侧按空文档降级。无外键
（画布层惯例：pool 连接下 `PRAGMA foreign_keys` 不可靠）；删主题 / 删书的级联清理不接——孤儿行
无害，读取一律按 scope 走，范围没了就再也查不到它。

**`canvas_components`（v84）** — 库里的一个组件：`id` / `name` / `height` /
`fields_json`（`[{key,label,default}]`）/ `body`（说明书之后的组件体）/ `source`（用户粘贴的原文，
改组件时原样回填）/ `created_at`。**刻意不分 scope**：组件是资产，跟字体、模板一个性质，
加 scope 只会逼用户在每个范围里重新粘一遍。

**scope 锚点**：`book` 镜头 = 单书画布，`project` 镜头 = 主题画布。同一本书的卡片可能两边都有
（早期卡落在 book 锚，现在从主题进来的落在 project 锚），MCP 的 `read_excerpts` 因此两边都读、
按 id 去重合并。

**老表已退役**：`canvas_clusters` / `canvas_nodes` / `canvas_edges` / `canvas_islands` /
`canvas_articles` / `canvas_materials` / `canvas_change_sets` / `canvas_node_sources` /
`canvas_merge_suggestions` / `cluster_embeddings` / `cluster_merged_sources` / `synthesis_sources`
**迁移历史与表结构原样保留、前端代码一行不读不写**；只有 Rust 的删书 / 删主题级联清理还会顺手
清这些表的行（见 data-model.md）。迁移只追加不改写，所以老迁移条目与它们的单测都留着。

## 关键交互

- **双击空白建卡**：`onDoubleClickCapture` 在捕获阶段只认 `react-flow__pane` 本体（卡内的双击目标
  不是 pane，天然不受影响）→ `screenToFlowPosition` 换算落点 → `addCardAt`。`zoomOnDoubleClick`
  关掉：双击手势全部让位给建卡与卡内进编辑，否则双击卡头标题会被 RF 抢去放大。空画布另给一个
  「写一张卡片」按钮（判据是 `cards.length === 0 && loadedScopeKey === scopeKey(scope)`，
  否则首次加载会闪一下空态）。新建的卡经 `pendingEditCardId` 挂载即进编辑态。
- **静止 / 编辑两态与滚轮裁决**（卡片的核心机制，全部围绕「滚轮归谁、拖动归谁」）：
  静止态 `editable=false`、内容区 `overflow:hidden`、不加 `nowheel` → 滚轮归画布缩放，拖哪都是拖卡；
  编辑态 `editable=true`、`overflow-y:auto`、内容区加 `nowheel + nodrag` → 滚轮滚卡内、按住是选文字。
  **卡头永远不加 `nodrag`**，任何时候都能拖着卡走。进：点内容区；出：`pointerdown` 捕获阶段判
  「点在卡外」（用 pointerdown 而不是 click——画布的 pane click 会先被 RF 拿去平移），退出即
  `flushSave` 存一次。
- **`/` 菜单**：九种基本方块（正文 / 小节标题 h2 / 子标题 h3 / 无序列表 / 有序列表 / 待办清单 /
  引文 / 表格 3×3 / 分割线，顺序即分组、不画分组标题），末尾追加「组件库」分组（每次唤起现算，
  入库/删除立刻生效；库为空时给一条置灰提示项，且只在空查询时出现）。浮层 portal 到 `document.body`
  按 `clientRect` 的屏幕坐标 fixed 定位——跟着卡片渲会吃画布 transform，一缩放就糊。
  选中索引由卡片持有（↑↓ 在 suggestion 插件那侧被拦下，组件自己收不到）。
- **组件契约与沙箱**：一段组件 = `<!--@component {json} -->` 说明书头 + 自包含 HTML/CSS/JS 组件体。
  说明书声明 `name` / `height` / `fields`；数据经 `window.DATA` 注入 iframe（拼 srcdoc 时把 JSON 里的
  `</` 打断成 `<\/`，否则数据里出现 `</script>` 就是一个注入口子）。iframe 只给 `allow-scripts`，
  且 `pointer-events:none`——第一档纯展示，点击/滚轮一律穿透给卡片。
  `srcdoc` 用 JS property 赋值而非 React `srcDoc` 属性：属性写法在 React 复用 DOM 节点时不保证重载。
- **插入即快照**：`body` / `height` / `fields` 全文进 TipTap attrs，随 `doc_json` 一起落库。库里改了、
  删了都影响不到已插入的方块——用户写下的东西不该被别处的编辑波及。代价是同一组件插十次存十份代码，
  组件体本就是几 KB 量级，这个交换划算。
- **落库时机**：正文/标题打字防抖 800ms（`SAVE_DEBOUNCE_MS`），退出编辑与卸载各补一次 flush；
  位置在 `onNodeDragStop` 单独写。两者分开写 SQL：拖动不该把编辑器里的半句话顺手覆盖回去。
- **拖动跟手**：受控模式必须接 `onNodesChange`，否则每帧 position change 被 xyflow 静默丢弃，直到
  松手落库、节点重建才一次性补 300ms 缓动飘过去。本地 `liveNodes` 是 RF 的受控源，`rfNodes` 变化经
  effect 同步，拖动进行中（`draggingRef`）暂缓同步防落库回流把卡弹回原位，松手时兜底补一次。
  拖动期间给容器挂 `canvas-dragging` 类，CSS 全局关节点过渡。
- **删卡二次确认**：卡头 hover 出 ✕ → `CanvasInner` 的 Dialog 确认 → `removeCard` 硬删。
  RF 自带删除键禁用（`deleteKeyCode={null}`），避免删了画布却没删库。
- **阅读栏宽度补偿**：`useReadingPanelCompensation` 用 `useLayoutEffect` 在首帧前立起标志、360ms
  （略大于面板 300ms 过渡）后关窗，窗口内的 `ResizeObserver` 回调按容器宽度差反向平移视口。
  容器同时给两处用：拖动标记类走 ref，观察者走 state（空画布→建第一张卡时容器才挂上，必须让
  观察者重新接一次）。
- **zIndex 手动分层**：`zIndexMode="manual"`，卡片一律 `zIndex: 3`；节点还给了 `initialWidth/Height`
  准值作白屏防线，首帧就有盒子。

## 约束

- **节点对象位置不变就复用缓存**（`cardNodeCacheRef`）：打字每 800ms 落一次库，`cards` 数组随之换
  身份；不缓存的话每轮都造出新节点对象，xyflow 会清掉全画布的测量值反复重测，卡片自己也跟着白重渲。
- **卡片的 `data` 里只放 `cardId` 与删除回调**，正文与标题的事实源在卡片自己的编辑器里。塞进 `data`
  会让每次防抖落库都把内容灌回编辑器、光标当场跳回开头。同理，卡片挂载时只从 store 读一次初始值。
- **回调走 ref 而不是闭包**：编辑器只在挂载时创建一次，`/` 菜单 handlers 与组件方块 host 若直接传函数，
  首帧闭包会被永久钉死在插件里（后续 setState 全打在旧闭包上）。
- **scope 用 primitives 做 memo 依赖**：父层 inline 的 scope 对象每帧换身份，直接进依赖数组会反复重载。
- **eslint 门禁仍在**：根 `eslint.config.js` 里那条规则作用域就是 `src/components/ConversationCanvas/**`
  （`react-hooks/exhaustive-deps` warn + `rules-of-hooks` error）。tsc 抓不到依赖数组抄漏（陈旧闭包），
  改这个目录后须 `pnpm exec eslint` 确认没有新的 "missing dependency"。
- 颜色只取 `--canvas-*` token（见 design-spec §1.7），禁止混用全局灰或裸色号。
- 「坏值当没有」的容错纪律贯穿三层：`doc_json` 解析失败当空文档、`fields_json` 脏值当没声明字段、
  `scope_kind` 脏值回落 `book`、快照里没有组件体时只坏那一格（`comp-block-broken`）而不是整张卡崩掉。

## 待决项

- **点卡内容进编辑，光标恒落文末**（`editor.commands.focus('end')`），没有按点击位置定位。
- **新建卡片不避让**：双击落点就是卡片左上角，与既有卡片重叠也不挪；空画布的按钮固定建在 (0,0)。
- **媒体方块未做**：`/` 菜单只有文本族，图片 / 音频 / 视频的存储方案未定。
- **组件方块 iframe `pointer-events:none` 的取舍**：换来「滚轮/点击穿透给卡片」的一致手感，代价是
  组件内部的按钮、输入一律点不动，数据只能从「编辑数据」表单单向流进去。要不要给某类组件开口子未定。
- **agent / MCP 往画布写内容的能力随老系统一起下线**（`submit_canvas_change_plan` / `write_article`
  已删），待按写作卡片模型重做：写一张卡、往某张卡里追加一段，都还没有对应的工具。
