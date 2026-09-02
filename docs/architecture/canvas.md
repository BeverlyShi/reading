# 研究画布（ConversationCanvas）

> **最后核实：2026-08-25（显式大纲呈现、v91 元数据、七类模板与可编辑生成卡接线）** ·
> 「岛 island → 簇 cluster
> → 节点 node → 大纲 → 文章产出物」那一整套已从代码里整体删除：`canvasStore` 全组切片、提炼 /
> 落位 / 关系 / 分岛 / 去重服务、结论卡 / 群岛 / 树形干支 / 大纲 rail / 产出物叠加层等组件、
> agent 的 `read_outline`/`submit_canvas_change_plan`/`write_article` 三件工具，一并清退。
> 历史实现见 git（`main..canvas-purge` 的三批清退提交），本文只写现状，不再保留逐次核实的
> 历史记录段——那些段落讲的全是已经不存在的东西，留着只会误导。
> 清退之后补进来的是**布局模板**（`canvas-layout-template` 分支批 1-3）：模板区域、槽位、
> 槽内卡片三态，以及 v85 / v86 两张新表。方案全文见
> `docs/画布布局模板-实施方案-20260823.md`。再往后是**卡内媒体块**（`canvas-media-blocks` 分支）：
> `/` 菜单多出图片 / 音频 / 视频三项，文件落进 app 数据目录、登记在 v88 的 `canvas_card_media`，
> 方案全文见 `docs/写作卡片内嵌媒体块-实施方案-20260823.md`。
> 与之并行的是**卡片引用与关联卡**（`card-refs` 分支批 1-3）：卡片正文里能指向另一张卡，被引用的卡
> 可以「收起」（v89 的 `collapsed` 列）只从引用处弹出，画布上第一次有了边——**从引用派生的只读
> 连线**。方案全文见 `docs/卡片引用与关联卡-实施方案-20260823.md`。
> 最新一批是**大纲智能呈现**：主题大纲（v90 三表）管理语义，v91 三表记录画布呈现版本、托管绑定、
> AI 基线与锁；`revise_outline` 只修订大纲，外部 Codex 经 inspect / present 显式呈现。生成卡可编辑，
> 与用户修改重叠的更新以原子冲突裁定保护。画布侧口径见下方「大纲智能呈现」，数据层 / MCP 工具 / 大纲页见
> [outline.md](outline.md)。

## 定位

研究主题画布 = **写作卡片的自由画布 + 可显式调用的 AI 呈现层**。一张卡片是一个子主题的一篇短文
（固定 380×460，内部是 Notion 式文档流），双击空白就地开写。用户可以自由摆放、缩放、增删；外部
Codex 也可以在读取真实 Catalog 和当前状态后，通过 `present_outline` 原子创建或增量更新托管内容。
画布上**唯一的一种边是从卡片正文里的引用派生出来的只读连线**：用户拖不出边，也删不掉边，
删的只能是引用文字本身（见下方「卡片引用」）。

画布上除自由卡片外还有第二种公民：**模板区域**。模板、卡片组件与样式预设统称**画布资产**，
都由 AI 造出草稿、经「我的资产」面板的审核队列裁定后入库（见下方「我的资产与资产审核」）；
`present_outline` 只能选 Catalog 中说明完整且真实可执行的模板，
画布上就长出一块区域，区域内按模板的骨架摆好一排槽位，卡片放进槽位里由模板说了算摆在哪。
两条口径贯穿始终：**编辑区域改的是槽位数据不是模板代码**（增删 / 排序 / 加子 / 扩格 / 露出 /
偏移全部只改 `slots_json` 再重跑一次 layout），以及**插入即快照**（区域存的是代码原文的拷贝，
库里改了删了都影响不到已插入的区域，同组件方块）。

入口在 `CanvasWorkspacePage`（`AppView='canvasWorkspace'`，project 或 book 镜头），以
`<ConversationCanvas scope readingPanelWidth />` 挂在右栏。

## 在哪里

`src/components/ConversationCanvas/`，共 29 个文件（含 `hooks/` 一个）：

| 文件 | 职责 |
|---|---|
| `index.tsx`（25 行） | 对外导出 + `ReactFlowProvider` 外壳；用 `scope.kind:scope.id` 作 key，切范围时整树重挂丢弃上一范围的视图态。外层再包一层 ErrorBoundary |
| `CanvasInner.tsx`（874 行） | 唯一的编排组件：从 `canvasCardStore` + `canvasRegionStore` 取卡片与区域 → 装配 RF 节点（区域父节点 / 槽内子卡 / 自由卡）与引用连线 → 接住双击建卡、拖动裁决与落库、删卡 / 删区域确认、露出切换、空态；挂载时另起一个 effect 扫一次媒体孤儿登记（`gcOrphanCardMedia`）。内层再包一层 ErrorBoundary 紧贴 ReactFlow |
| `CanvasErrorBoundary.tsx`（69 行） | class 组件错误边界：`componentDidCatch` 记日志，fallback 是居中卡片 + 「重新加载」按钮（重置状态触发重渲）。两层挂载（index 外壳 + 紧贴 ReactFlow） |
| `CanvasZoomPill.tsx`（48 行） | 左下竖向视图药丸：放大 / 缩小 / 适应屏幕（BEV-226，替 RF 自带 Controls），颜色全取 `--canvas-*` |
| `WritingCardNode.tsx`（856 行） | 写作卡片本体：TipTap 编辑器 + 静止/编辑两态 + 卡头标题与删除入口 + 防抖落库 + `/` 菜单与组件 / 媒体方块的宿主（落库成功后顺手跑一次卡内媒体 GC）；槽内卡还多一层露出三态（`full`/`title`/`dot`）与 hover 上报；引用那条线的宿主也在这里（点引用、悬停浮条、选区工具条、选卡器、悬空引用退普通、弹出态的卡头三件套、两个隐藏 Handle）。导出 `WRITING_CARD_WIDTH/HEIGHT`（380/460）、`WRITING_CARD_TITLE_HEIGHT`（48）、`WRITING_CARD_DOT_SIZE`（24） |
| `presentationBlockExtension.ts` | 给 TipTap 顶层基础块与 `compBlock` 注册稳定呈现元数据属性；旧用户块无这些属性仍可正常读写 |
| `SlashMenu.tsx`（261 行） | `/` 方块菜单三合一：`SLASH_ITEMS`（十二种基本方块，含图片 / 音频 / 视频三个媒体项）、`createSlashMenuExtension`（基于 `@tiptap/suggestion` 的扩展）、`SlashMenu` 浮层（portal 到 body 按屏幕坐标 fixed 定位） |
| `CompBlockNode.tsx`（182 行） | 卡片里的组件方块：atom 块级 TipTap 节点，NodeView 渲沙箱 iframe（`sandbox="allow-scripts"` + `srcdoc`），hover 出「编辑数据 / 删除」工具条 |
| `MediaBlockNode.tsx`（229 行） | 卡片里的媒体方块：atom 块级 TipTap 节点，attrs 只有 `mediaId`/`kind`/`ext`/`fileName`，NodeView 现算 asset URL 渲 `<img>` / 原生 `<audio controls>` / `<video controls>`（容器带 `nodrag nowheel`），hover 出「删除」。另导出 `insertMediaBlock(editor, kind, range)` 给 `/` 菜单调 |
| `AssetManagerPanel.tsx`（约 700 行） | 「我的资产」面板（Dialog）+ 具名导出 `AssetManagerEntry`（画布右上工具行那颗按钮，带待审角标）：四个 tab（风格 / 卡片组件 / 模板 / 审核），前三个是资产目录（预览、改名、删除、恢复，模板还能应用到画布），末一个是 AI 送审队列与三个裁定 + 交互式预览。开关状态放 `assetReviewStore`，送审那一刻能从 services 侧把面板掀开 |
| `ComponentDataForm.tsx`（74 行） | 组件方块的数据表单（Dialog）：按说明书 `fields` 弹一张表单手填，插入前填一次、事后还能改 |
| `CardRefMark.ts`（74 行） | 引用的 TipTap mark（`cardRef { cardId }`，`inclusive:false`）：`parseHTML` 认 `span[data-card-ref]`，`renderHTML` 出同形状的 span。**mark 自己不管点击**——editable=false 时 ProseMirror 不派发 `handleClick`，点击统一由卡片容器按 `closest('[data-card-ref]')` 处理。另出 `cardRefRangeAt(doc, pos, cardId)`：由一个文档位置左右扩出「这一处」引用的范围（取消关联只拆手指底下那一处） |
| `SourceRefMark.ts`（36 行） | 材料出处的 TipTap mark（`sourceRef { chunkId }`，`inclusive:false`）：`parseHTML` 认 `span[data-source-ref]`，`renderHTML` 出同形状的 span。形制照 `CardRefMark`，**同样不管点击**——点击由卡片容器按 `closest('[data-source-ref]')` 认出来交画布层跳原文。mark 名取自 `cardContent.SOURCE_REF_MARK`，生成器与编辑器共用一个常量 |
| `CardRefHoverTip.tsx`（51 行） | 引用文字的悬停浮条：`[目标卡标题] 打开 取消关联`，portal 到 body 按屏幕坐标 fixed，根上 `data-card-ref-tip` 供两处「点外面就收」的监听放行 |
| `CardRefPicker.tsx`（93 行） | 「关联卡片」选卡器（Dialog）：搜标题挑一张当前范围的已有卡，或「新建关联卡片」。只负责挑哪一张，不碰编辑器、不碰库 |
| `RefEdge.tsx`（70 行） | 引用连线的边组件：floating edge，端点按两张卡此刻的矩形现算（`computeRefAnchors`）而不是吃 handle 位置；`getBezierPath` + `BaseEdge` + 末端一颗小圆点（不用箭头 marker，保持画面轻） |
| `OrphanCardDialog.tsx`（61 行） | 孤儿卡对话框：一张收起的卡没有任何入引用了，当面问「放回画布 / 一并删除」。默认动作是放回——保住内容是这里的安全侧 |
| `StylePreviewBar.tsx` | 样式预设的预览浮条：AI 造出草稿后先在画布上临时套一下，浮条给「退出预览」（覆盖只在内存里，见 `canvasStyleStore`） |
| `LayoutRegionNode.tsx`（301 行） | 模板区域节点：标题条（唯一拖动手柄 `.tpl-region-head`，挂参数 / 编辑代码 / 删除区域 / grid 的加行加列）+ 皮肤 iframe + 槽位层（空槽建卡、标签双击改名、`SlotToolbar`）。槽位动作一律走 `slotOps` 纯函数 → `setSlots`。导出 `regionBoxSize`（外框 = 皮肤宽 + 图例栏宽） |
| `RegionParamsPanel.tsx`（124 行） | 区域参数面板：按 manifest 的 `params` 声明生成 number 滑块 / boolean 开关 / select / text，改即重渲；数值型本地草稿 + 100ms 节流提交，免得拖滑块把 Worker 与 SQLite 打满 |
| `SlotToolbar.tsx`（70 行） | 槽位 hover 工具条：按槽位模型出按钮（list 前插/后插/上移/下移，tree 加子/加兄弟/折叠，grid 只删），加通用的露出三选与「归位」。按钮不做事，动作原样交回区域节点 |
| `canvasTokens.ts`（26 行） | `CANVAS_TOKEN_NAMES` 白名单 + `readCanvasTokens()`：把当前 `--canvas-*` 的计算值读出来喂给皮肤文档（独立文档继承不到应用的 `:root`） |
| `slotOverlay.ts`（31 行） | 槽位的两个「此刻态」（拖动落点 `drop` / 指针停在哪张槽内卡 `hover`）的 context：`SlotOverlayContext` + `useSlotOverlay(regionId)` |
| `constants.ts`（19 行） / `types.ts`（11 行） | `NODE_TYPES` 两项（`writingCard` + `layoutRegion`）+ `EDGE_TYPES` 一项（`refEdge`）· `ConversationCanvasProps` 只有 `scope` + `readingPanelWidth` |
| `hooks/useReadingPanelCompensation.ts`（41 行） | BEV-211 翻书不晃：阅读栏宽度一变，按容器宽度变化量反向平移视口，把内容钉在原地 |
| `canvas.css`（1029 行） | 画布专属样式：节点位移过渡（`.canvas-dragging` 时全关）、`.writing-card*` 卡片外观与两态（含 `.writing-card-collapsed` / `.writing-card-dot` / `.writing-card-popup` 弹出卡 / `.writing-card-flash` 平移后的一次高亮）、`.card-ref*` 引用文字与选区工具条 / 悬停浮条、TipTap 内容排版（scoped 到卡内，不引 typography 插件）、`.comp-block*` / `.media-block*` 方块与工具条、`.asset-*` 我的资产面板（tab / 资产卡 / 审核栏 / 迷你画布）、`.tpl-region*` / `.tpl-slot*` / `.tpl-params*` 区域与槽位 |

状态与落库：

| 文件 | 职责 |
|---|---|
| `src/stores/canvasCardStore.ts`（170 行） | 卡片内存层：`cards` / `loadedScopeKey`（防切范围串场）/ `pendingEditCardId`（新建卡挂载即进编辑的一次性信号）/ `flashCardId`（平移到目标卡后闪一下的一次性信号）/ `refPopup`（此刻弹出的那张关联卡 + 返回栈）；`loadCards` 用模块级 `loadSeq` 保证只有最后一次发起的加载能写回。`setCardCollapsed` / `openRefPopup` / `replaceRefPopup` / `popRefPopup` / `closeRefPopup` 是引用那条线的全部动作 |
| `src/stores/componentLibraryStore.ts`（50 行） | 组件库内存层：全局不分 scope，模块级 `inflight` 把多入口的并发加载合并成一次读库 |
| `src/stores/canvasRegionStore.ts`（220 行） | 区域内存层：形状同卡片 store（`loadedScopeKey` + `loadSeq` 防串场），但每条区域还挂着**一次渲染结果**（`render`：manifest / placements / size / flat / skinDoc，或 `error`）——库里存的只是输入，骨架要跑用户代码才有。`setSlots` / `setParams` / `updateSource` 改完即 `rerender`，异步结果按每区域一份 `renderSeq` 丢弃过期的那次；token 由宿主经 `setTokensProvider` 注入，store 自己不读 DOM |
| `src/stores/assetReviewStore.ts` | 「我的资产」面板的外壳态：开关、当前 tab、待审草稿队列（`refresh` 读 `listDraftsForReview`，角标数就是它）。放 store 是因为送审那一刻要从 services 侧掀开面板并切到审核 tab |
| `src/stores/canvasStyleStore.ts` | 画布此刻生效的样式预设覆盖：画布级一份、每块区域各一份，外加一层不落库的**预览**覆盖（压在画布级之上、区域级之下）。`useCanvasStyleVars()` 给出「画布级 ⊕ 预览」那一份，由**工作台那一列**与画布容器写成内联变量 |
| `src/services/canvas/cardDocs.ts`（138 行） | `canvas_cards`（v83 + v89 的 `collapsed`）读写：list / create / **内容、位置、收起态分开 UPDATE** / delete |
| `src/services/canvas/cardMedia.ts`（256 行） | `canvas_card_media`（v88）的登记与回收：白名单 `kindOfExt`/`mimeOfExt`、`pickAndImportCardMedia`（弹选择器 → Rust 拷贝 → 登记，INSERT 失败回滚文件）、`cardMediaSrc`（asset URL，按 key 缓存）、`gcCardMedia` / `gcOrphanCardMedia` 两条回收、`collectMediaIds`（扫文档 JSON 收「还活着」的 mediaId） |
| `src/services/canvas/cardRefs.ts`（126 行） | 引用关系的全部纯计算：`extractCardRefs`（扫一份 doc_json 里的 `cardRef` mark）、`buildRefIndex`（target → 引用它的 source 集合）、`deriveRefEdges`（两端都在画布上才画线）、`findOrphanCollapsed`（收起且无外部入引用）。按 docJson 字符串身份做缓存——打字落库不重扫全画布 |
| `src/services/canvas/refEdgeGeometry.ts`（63 行） | 引用连线的端点几何（纯函数，连 `Position` 枚举都不引）：`computeRefAnchors` 按两张卡的矩形挑「离得最近的那两条边的中点」，水平分得开走左右、投影重叠才退化成上下 |
| `src/services/canvas/componentManifest.ts` | 复用 core 的组件说明解析与 AI 完整性判断，并提供 App 侧默认值 / iframe 文档兼容适配 |
| `src/services/canvas/componentLibrary.ts`（95 行） | `canvas_components`（v84）读写；入库前先过 `parseComponent`，坏代码在门口挡下 |
| `src/services/canvas/componentSample.ts`（55 行） | 一段样例组件，如今只作解析器测试的正例输入（面板不再有「填入样例」入口） |
| `src/services/canvas/templateEngine.ts`（689 行） | 模板契约的全部纯计算：`evaluateTemplate`（`new Function` 求值 + 校验 → manifest + 函数引用）、`seedSlots`、`flattenSlots`、`runLayout`、`buildSkinDoc`、`renderTemplate`（一次跑完的总入口）、`defaultParams`、`collectSlotCards`、`slotOps`（对 `RawSlot[]` 的十几种纯操作）。导出常量 `CARD_METRICS`（380/460/48/24）与 `SECONDARY_W`（240）。**不 import 任何组件文件**——这份代码要能原样搬进 Worker |
| `src/services/canvas/templateWorker.ts`（34 行） | Worker 入口：收 `{ kind:'manifest'\|'render' }`，调引擎，JSON 进 JSON 出；用户代码写成死循环也只卡住这一个线程 |
| `src/services/canvas/templateRuntime.ts`（78 行） | 主线程桥：`getManifest(code)` / `render(code, input)` 返 Promise，请求带 id 配对；Worker 懒建、起不来（jsdom / 打包姿势）就退回主线程直调引擎，Worker 崩了则在途请求全 reject 并重建 |
| `src/services/canvas/templateSamples.ts` | 七类内置模板资产，Catalog 对应的真实运行时来源 |
| `src/services/canvas/templateLibrary.ts`（75 行） | `canvas_templates`（v85）读写：`listTemplates` / `addTemplate`（入库前先 `evaluateTemplate`，坏代码在门口挡下）/ `deleteTemplate` |
| `src/services/canvas/regions.ts`（192 行） | `canvas_regions`（v86）读写：`listRegions` / `createRegion` / `updateRegionSlots` / `updateRegionParams` / `moveRegion` / `updateRegionSource` / `deleteRegion`——**按「改了什么」分开写**，拖一下区域不该把正调着的参数覆盖回去 |
| `src/services/canvas/slotDrop.ts`（83 行） | 拖动落点的几何裁决（纯函数、不碰 RF 与 DOM）：`hitEmptySlot`（卡片中心压在哪个空槽上）、`classifyDrop`（`stay` / `detach`，阈值 `DETACH_THRESHOLD=60`）、`sameSlotHit` |
| `src/services/canvas/dbUtil.ts`（48 行） | 落库基础设施：`SCOPE_COL` 运行时列名白名单、`execWithRetry`（SQLITE_BUSY 退避重试 + CHECK 违例转友好错误）、`assertExactlyOneAnchor` |
| `src/services/canvas/types.ts`（13 行） | `CanvasScope` / `ScopeKind` / `scopeKey` |
| `src/services/canvasService.ts`（16 行） | barrel，只做再导出，保持历史 import 路径 `./canvasService` 不变 |
| `src/services/presentation/` | Catalog 适配、呈现状态读取、稳定块对账与跨表原子应用；另有资产那两层——`assetInventory.ts`（三类资产的统一目录：列举 / 改名 / 软删 / 恢复）与 `assetDrafts.ts`（AI 送审的草稿队列与三个裁定，批准只签一次性 `approval_token`，发布仍由 AI 拿着凭证回来做） |

跨面板信号不再走画布：对话里点引用跳原文由独立的 `src/stores/citationJumpStore.ts` 承担
（原 `canvasStore` 的 pending 信号族随 store 一起删除）。

## 数据模型

画布不再有层级——**一个 scope 下就是一排平铺的卡片**；要成结构就往模板区域里放，结构由区域的
`slots_json` 记，卡片本身仍然只是卡片。卡片之间唯一的关系是**引用**，而引用没有自己的表：它是
正文里的一个 TipTap mark，活在 `doc_json` 里（见下方「卡片引用」）。

**`canvas_cards`（v83）** — 一张卡：

| 列 | 说明 |
|---|---|
| `id` | UUID |
| `scope_kind` / `scope_id` | 与 `CanvasScope` 同口径（`'book' \| 'project'`）。刻意**不拆成 `book_id`/`project_id` 走 CHECK 锚点**：卡片层不参与簇/节点那套多态锚点不变量，两列一个联合索引就够读 |
| `x` / `y` | 画布坐标（REAL）。拖动松手单独写这两列 |
| `title` | 卡头标题，单独成列而不塞进文档：列表 / 检索要能单独读到它，不该为拿一个标题去解析整份文档 |
| `doc_json` | TipTap `editor.getJSON()` 的序列化原文，**事实源**。服务层只搬运不解析——文档结构属于编辑器。卡片之间的引用（`cardRef` mark）也在这里面，没有引用表 |
| `collapsed` | **v89**：收起态（0/1）。收起的卡在画布上没有节点、不参与连线，只能从引用它的卡里点开弹出。收起时不清 `x/y`（旧坐标留着无害，钉回画布时重写） |
| `created_at` / `updated_at` | 列表按 `created_at` 升序 |

`title` 与 `doc_json` 均 `NOT NULL DEFAULT ''`，空串即「还没写」，读取侧按空文档降级。无外键
（画布层惯例：pool 连接下 `PRAGMA foreign_keys` 不可靠）；删主题 / 删书的级联清理不接——孤儿行
无害，读取一律按 scope 走，范围没了就再也查不到它。

**`canvas_components`（v84）** — 库里的一个组件：`id` / `name` / `height` /
`fields_json`（`[{key,label,default}]`）/ `body`（说明书之后的组件体）/ `source`（用户粘贴的原文，
改组件时原样回填）/ `created_at`。**刻意不分 scope**：组件是资产，跟字体、模板一个性质，
加 scope 只会逼用户在每个范围里重新粘一遍。

**`canvas_templates`（v85）** — 库里的一个布局模板：

| 列 | 说明 |
|---|---|
| `id` | UUID |
| `name` / `slot_model` | 解析自代码的冗余列，左栏列表要显示；不想为列个名字把每行代码都求值一遍 |
| `source` | 用户粘贴的代码原文，**唯一事实源**（`params` / `layout` / `skin` 是函数，落不了库，用时现求值） |
| `created_at` | 列表按它升序 |

同 `canvas_components` **刻意不分 scope**：模板是资产，这本书里攒的四象限换个主题照用。

**`canvas_regions`（v86）** — 画布上的一块模板区域：

| 列 | 说明 |
|---|---|
| `id` | UUID |
| `scope_kind` / `scope_id` | 与 `canvas_cards` 同口径；一条 `(scope_kind, scope_id)` 索引 |
| `name` / `slot_model` | 冗余自代码，标题条与裁决直接读 |
| `source` | 模板代码的**快照**，与 v85 的库记录没有引用关系 |
| `x` / `y` | 区域左上角的画布坐标（REAL），拖标题条松手单独写 |
| `params_json` | `{ key: value }` 当前参数值；缺省回落代码里声明的 `value` |
| `slots_json` | 槽位数据，**原始树 / 列表**（`RawSlot[]`）而不是拍平后的结果 |
| `rows` / `cols` | grid 模型的格数（「加一行 / 加一列」加出来的，其余模型恒 1/1） |
| `created_at` / `updated_at` | 列表按 `created_at` 升序 |

`slots_json` 的元素形状（`RawSlot`，定义在 `templateEngine.ts`）：

```ts
type RawSlot = {
  id: string; label: string;
  cardId?: string | null;                // 槽里放的卡（canvas_cards.id）
  offset?: { dx: number; dy: number };   // 槽内偏移（拖偏后钉住）
  reveal?: 'full' | 'title' | 'dot';     // 用户手动覆盖；缺省用模板的 reveal(slot)
  collapsed?: boolean;                   // tree
  children?: RawSlot[];                  // tree
  cell?: { row: number; col: number };   // grid
};
```

**`canvas_cards` 一列没加**：卡片归属哪个槽只由 `slots_json` 的 `cardId` 决定，卡在槽里时它自己的
`x/y` 不再有意义（位置每次由 layout 现算）。脱槽、删槽、删区域时按最后一次渲染的绝对坐标写回 `x/y`，
卡片**释放为自由卡而不是被删掉**——用户写下的字不该跟着一块骨架一起消失。拍平结果与 placement
一律不落库：那是每次渲染现算的，存下来只会在模板改版后互相打架。

**呈现元数据（v91）**：`canvas_presentations` 记录主题级呈现版本、最近 Plan 和 Catalog 版本；
`canvas_presentation_bindings` 记录 region / card / block 与大纲节点、Plan block key 的托管绑定；
`canvas_presentation_aspects` 按 title / layout / presentation / content / component_data 保存锁和最近 AI
基线。当前值与 `user_modified` 在读取时计算，避免用户每次编辑再同步一份事实源。

**scope 锚点**：`book` 镜头 = 单书画布，`project` 镜头 = 主题画布。同一本书的卡片可能两边都有
（早期卡落在 book 锚，现在从主题进来的落在 project 锚）。曾经读这两个锚的 MCP `read_excerpts`
已随画布冻结退役删除（2026-09-02）。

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
  静止态 `editable=false`、内容区 `overflow:hidden`、不加 `nowheel` → 滚轮归画布缩放；
  编辑态 `editable=true`、`overflow-y:auto`、内容区加 `nowheel + nodrag` → 滚轮滚卡内、按住是选文字。
- **正文只选字、拖卡只认卡头**：full 形态的卡片节点挂 `dragHandle='.writing-card-head'`，正文两态下
  都能直接划选（还要在 CSS 里把 RF 给每个节点挂的 `user-select:none` 掀掉）；缩略形态（`title`/`dot`）
  不挂——`dot` 的根本没有 `.writing-card-head`，指过去就成了拖不动的卡，而缩略形态本就没有正文可选。
  进编辑：正文上 `pointerdown` → `pointerup` 位移 < 4px 且没留下选区才进（划选完松手也会冒一次
  click，只认 click 会把选区当场吃掉）；出：`pointerdown` 捕获阶段判「点在卡外」（用 pointerdown
  而不是 click——画布的 pane click 会先被 RF 拿去平移），退出即 `flushSave` 存一次。
- **`/` 菜单**：十二种基本方块（正文 / 小节标题 h2 / 子标题 h3 / 无序列表 / 有序列表 / 待办清单 /
  引文 / **图片 / 音频 / 视频** / 表格 3×3 / 分割线，顺序即分组、不画分组标题；三个媒体项插在引文与
  表格之间，和其余九项一样不带图标），末尾追加「组件库」分组（每次唤起现算，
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
- **删除一律不弹窗，靠撤销兜底**：卡头 ✕、区域标题条「删除区域」、框选操作条三个入口全部收在
  `CanvasInner` 的 `runDelete` 一处，走 `services/canvas/batchDelete`（单删 = 只有一个成员的批量删）：
  删前拍一份快照压进内存撤销栈，Ctrl/⌘+Z 按原 id 放回来。顺带统一了三件事——失去全部入口的收起卡
  连带删、被删卡片占着的槽位腾空、被删区域里没选中的卡释放成自由卡。
  RF 自带删除键禁用（`deleteKeyCode={null}`），避免删了画布却没删库。
- **框选**：两条触发路径——按住 Shift 拖拽（从画布空白起手：卡片挂 `nokey`，卡内的 Shift+拖仍归
  编辑器选字），或右上角「框选」开关（开着时左键拖即画框，平移让给中键 / 右键）。碰到就算选中
  （`SelectionMode.Partial`），卡片与区域一视同仁，底部中间浮出操作条。选中态的事实源是画布自己的
  `selectedIds` 而非 RF 内部：`onNodesChange` 里加了一道闸，**只认框选手势期间的「选中」**——写作卡
  点进去是写字，点一下 / 拖一下不该让它进选中态；取消选中（点空白、Esc）任何时候都放行。
- **阅读栏宽度补偿**：`useReadingPanelCompensation` 用 `useLayoutEffect` 在首帧前立起标志、360ms
  （略大于面板 300ms 过渡）后关窗，窗口内的 `ResizeObserver` 回调按容器宽度差反向平移视口。
  容器同时给两处用：拖动标记类走 ref，观察者走 state（空画布→建第一张卡时容器才挂上，必须让
  观察者重新接一次）。
- **zIndex 手动分层**：`zIndexMode="manual"`，区域 `zIndex: 1`、引用连线 `2`、卡片 `zIndex: 3`
  （槽内卡盖在区域上）、弹出卡 `9`；节点还给了 `initialWidth/Height` 准值作白屏防线，首帧就有盒子。

### 卡片引用与关联卡

- **引用 = 正文里的一个 mark，没有引用表**：`cardRef { cardId }` 活在 `doc_json` 里，谁引用了谁由内存
  里整批卡片现扫（`cardRefs.ts`，按 docJson 字符串身份缓存）。连线、孤儿判定、「能不能收起」全部
  从这份反向索引派生。建表的代价是给编辑器里每次撤销 / 重做都配一份事务同步，远大于扫几十份 JSON。
- **打引用**：两态下划选一段正文 → 选区上方浮出「关联卡片」（只此一件事，打开 / 取消关联都在悬停
  浮条上）→ `CardRefPicker` 挑一张已有卡，或「新建关联卡片」（选中文字直接当新卡标题，新卡默认
  `collapsed`）。选区一律从 **DOM** 上读再用 `posAtDOM` 换算成文档位置：`editable=false` 时只看
  编辑器自己那份 selection 就永远看不到静止态的划选。浮条与选卡器都活在编辑器之外，所以卡片的
  「点卡外退编辑」要放它们一马（`modalOpenRef` 守卫 + `[data-card-ref-toolbar]` / `[data-card-ref-tip]`
  白名单）；选区必须在开选卡器**之前**记下来，弹窗一开选区就没了。
- **悬停浮条 / 取消关联**：指针停在一处（非悬空）引用上 300ms → 浮出 `[目标卡标题] 打开 取消关联`，
  移进浮条不收、离开 200ms 后收。「取消关联」只拆掉手指底下那一处 mark（`posAtDOM` 定位 +
  `cardRefRangeAt` 左右扩），**先 `flushSave` 再通知画布层**——画布层要按「这条引用已经没了」的文档
  去数目标卡还剩几个入口。`CanvasInner.handleUnlinkRef` 善后：目标卡收起着且这是最后一条来自他卡的
  入引用 → 当场 `setCardCollapsed(false, 源卡侧边)` 放回画布 + toast「已取消关联，卡片已放回画布」；
  否则只是少一根线 + toast「已取消关联」。这条路径不进孤儿确认框（已经当场放回，扫不到它）。
- **点引用的两条路**（`CanvasInner.handleRefClick`）：目标卡**在画布上** → 不弹第二张（同一张卡不该
  同时有两个身体），`setCenter` 平移过去 + 闪一下描边（`flashCardId` 一次性信号，卡片自己消费）；
  目标卡**收起了** → 在源卡侧边弹出一张临时卡。悬空引用（目标卡已删）点了不做事——样式上它早就
  退回普通文字了（只加 `.card-ref-dangling` 类，**不改写文档**：卡有可能是误删后又找回来的）。
- **弹出卡**：一个临时 RF 节点（`type` 仍是 `writingCard`，`data.popup` 一开就换套卡头），完整复用
  写作卡片（可编辑、防抖落库），落点是源卡侧边 24px、纵向对齐源卡顶边，右边放不下一整张就往左弹。
  同一时刻只有一张：在弹出卡里再点引用是**原地换一张**（被换掉的压进返回栈，卡头出「← 返回」），
  源卡始终不变，所以整条引用链都停在同一个位置，读起来像翻页。卡头不给拖（拖走了下次弹出又回原处）、
  不给删，只有「← 返回 / 钉到画布 / 关闭」。关闭：点弹出卡之外的任何地方（`pointerdown` 捕获阶段），
  放行引用文字本身（再点同一处由 store 的 toggle 关）、悬停浮条、选区工具条、任何 Dialog。
- **钉到画布 / 收起**：钉 = `setCardCollapsed(id, false, 弹出位置)`——弹出位置本来就在自由画布坐标系里，
  原地落位，不进任何区域。收起 = 卡头 hover 出的按钮，**只有存在别的卡引用它时才渲染**（没有入引用，
  收起了就再也点不开）；卡在槽里时先脱槽再收起（槽位留着一张看不见的卡，模板那边就永远排不进新卡）。
- **连线**：`deriveRefEdges(cards)` 现算，两端都在画布上（都不 `collapsed`）才画，自引用不画。边是
  `refEdge`（`selectable:false, focusable:false`），端点不吃 handle 位置而是按两张卡此刻的矩形现算
  （floating edge，`computeRefAnchors`）——卡片上那两个 1px 全透明的 Handle 只是为了满足 RF「没有
  handle 就不渲染边」的前置条件。用户拖不出边也删不掉边，**删的只能是引用文字本身**。
- **孤儿卡**：收起了、又没有任何别的卡引用它——画布上没有节点，也没有入口点开，等于凭空消失。
  判定时机只有两处：**退出编辑态并存过盘之后**（不是每 800ms 那次防抖——打字途中弹窗会打断输入）
  与**删卡确认之后**（先按「删掉这张之后」的样子算孤儿，再 `removeCard`）。有孤儿就逐个弹
  `OrphanCardDialog` 问「放回画布 / 一并删除」，放回的落点优先用它此刻显示的位置，否则视口中央。

### 布局模板

- **模板契约**：一段模板代码求值出一个对象（全文见 `docs/画布布局模板-实施方案-20260823.md` 第二节）：
  `name`、`slotModel`（`'list' | 'tree' | 'grid'`，必填）、`params`（可选，宿主据此生成参数面板：
  `number` / `boolean` / `select` / `text`）、`region`（可选最小尺寸）、`initialSlots`（可选种子槽位）、
  `layout(slots, params, region)`（必填纯函数，返回 `{ placements, size?, extras? }`）、
  `skin(slots, placements, params, region, extras)`（必填，返回 HTML）、`chrome(slot, placement, index)`
  （可选外衣）、`secondary(slots)`（可选图例栏）、`reveal(slot)`（可选默认露出程度）。
  `layout` 收到的是**拍平后**的槽位（`FlatSlot`：`id/label/depth/parentId/index/order/cell/collapsed/
  hasChildren/reveal/title/hasCard`），`region` 里的 `cardW/cardH/titleH/dotSize` 恒为 `CARD_METRICS`——
  **模板不决定卡片多大，只决定放哪**。校验只卡三条：`slotModel` 认得、`layout` / `skin` 是函数。
- **代码在 Worker 里跑，皮肤在 iframe 里显**：求值（`new Function`）正常路径只发生在
  `templateWorker.ts` 里（没有 DOM、没有主线程引用，死循环也只卡自己），JSON 进 JSON 出；
  Worker 起不来时 `templateRuntime` 才退回主线程直调引擎——那是下策，不是常态。Worker 把
  skin + chrome + secondary 拼成
  一份完整 HTML 文档（`buildSkinDoc`），主线程原样塞进 `sandbox=""`（**不给脚本**，比组件方块还紧）
  + `pointer-events:none` 的 iframe。皮肤里写 `var(--canvas-accent)` 能生效是因为宿主把
  `readCanvasTokens()` 读到的值注进了文档的 `:root`；这些值落在 `<style>` 里，所以**必须过白名单**
  （`SAFE_TOKEN`），一个 `</style>` 就能从变量值里闭合出标签来。`srcdoc` 同样走 JS property 赋值。
- **区域 = RF 父节点，槽内卡 = `parentId` 子节点**：区域节点 `type:'layoutRegion'`、
  `dragHandle='.tpl-region-head'`（只有标题条能拖——区域体上盖着槽位框与卡片，整块可拖会把点击全吃掉），
  `style` 的宽高来自 `regionBoxSize`（皮肤宽 + 有图例才加的 240px）。槽内卡的 `position` 就是
  `placement + offset`（相对区域），拖区域时卡片自动跟着走，编辑 / 落库 / 删除逻辑全复用同一个
  `WritingCardNode`。装配时**父节点必须排在子节点前面**（`@xyflow/react` 12 的硬要求）。
- **槽位工具条**：`SlotToolbar` 按 `slotModel` 出按钮，任何一个动作都是同一条链路——
  `slotOps.xxx(slots, ...)` 纯函数算出新的 `RawSlot[]` → `setSlots` → 落库 + 重跑 layout，
  模板代码一个字不改。空槽的工具条跟着自己的 CSS `:hover`；有卡的槽 hover 归卡片管（卡片是另一个
  RF 节点，CSS `:hover` 隔着 DOM 够不着），由卡片把指针进出报回画布、画布再点名 `.shown`。
- **露出三态**：`full`（380×460 整张卡）/ `title`（只剩 48px 卡头）/ `dot`（24px 圆点，hover 出标题）。
  默认值由模板的 `reveal(slot)` 给（如大纲树 `depth >= 2` 只露标题），用户在工具条上手动选的写进
  `slots_json` 的 `reveal` 覆盖它。点圆点、点收起卡头的空白处即回 `full`；卡片被收起时若正在编辑，
  退出编辑态并补一次 `flushSave`（编辑只在 `full` 态发生）。
- **参数面板**：标题条「参数」开一个浮层，控件由 manifest 的 `params` 声明生成，改一下就重渲一次
  （所见即所得才调得动）。数值型走本地草稿 + 100ms 节流提交；点区域外收起（捕获阶段 `pointerdown`，
  同卡片退编辑态的口径）。
- **拖动裁决四选一**（松手时在 `settleCardDrop` 一处判完）：卡片中心压在别的**空槽**上 → 入槽 / 换槽
  （跨区域时两块区域各写各的槽位）；还在本区域里 → 记一段槽内 `offset`，位置不弹回；卡片中心离区域
  边界超过 60px（`DETACH_THRESHOLD`）→ 脱槽，槽位腾空、卡片写回绝对坐标变自由卡；自由卡没压中任何
  空槽 → 老口径的 `moveCard`。几何判定全在 `slotDrop.ts` 的纯函数里，画布只负责把「此刻的盒子」喂
  进去。脱槽边界取的是区域**外框**（含图例栏）——用户眼里那才是区域的边。
- **落点高亮走 context 而不是节点 data**：拖动中命中的空槽要点亮、hover 的槽要出工具条，这两个都是
  「此刻态」，落库没有意义，塞进 RF 节点的 `data` 更不行——拖动期间 `liveNodes` 本就停止同步
  （见上面的跟手机制），改 `data` 根本送不进画布。所以走 `SlotOverlayContext`：画布持有值，区域节点
  用 `useSlotOverlay(regionId)` 直接读，节点对象一个字不动。拖动中命中没变就一个 state 也不改，
  免得每帧惊动区域节点。
- **上画布只有一个入口**：「我的资产」面板模板 tab 上那颗「应用」，插入即快照。落点：首块放视口
  中央（往上让 260px 让标题条进视野），已有区域时排到最右那块的右侧 + 80px——两块区域叠在一起谁也
  看不清。手改区域代码的入口已随老面板一起下线，模板要改就让 AI 重造一份送审。
- **图例只在标题落库时重渲**：带 `secondary` 的模板要拿槽内卡的标题列目录，画布按「区域内所有卡标题
  拼成的签名」判变化，跟的是 store 里的标题（卡片打字每 800ms 才落一次库），不跟每一次按键。

### 我的资产与资产审核

- **一个面板四个 tab**：画布右上工具行原来摆着四颗按钮（组件库 / 模板库 / 资产审核 / 我的资产），
  做的是同一件事的四个切面，现已合成一个「我的资产」面板：**风格 / 卡片组件 / 模板 / 审核**。
  前三个是资产目录（预览 + 改名 + 删除 / 恢复，模板还多一颗「应用」），第四个是待审队列，
  角标就是队列长度。
- **三类资产走同一条审核链**：AI 造出草稿 → 送审 → 面板里裁定「批准发布 / 要求修改 / 放弃」。
  样式预设过去可以直接落库，现在与模板、组件同口径一起排队。**批准只签一次性 `approval_token`，
  面板自己不发布**——发布是 AI 拿着凭证回来做的事，草稿内容再改一个字就得重新送审。
- **删除是软删**：三类资产一律置 `status='retired'`，卡片压暗留在原地并把「删除」换成「恢复」。
  画布上已经用着它的地方一个像素都不会变（模板 / 组件插入即快照，样式预设按 `(id, version)` 取值），
  删除只表示「以后别再选它了」。改名同理不产生新版本。
- **审核那栏的预览是可交互的**（不再有少量 / 典型 / 超量三档假数据）：模板按 manifest 的
  `initialSlots` 现搭一套槽位，「＋加一条 / －减一条」走的是画布上真实的 `slotOps`（列表与树追加
  同级到末尾，网格按行增减；最少 1 条、最多 12 条），改完重跑一次 layout，**只改内存不落库**；
  组件按说明书默认值渲染一份（原子块没有档位可切）；两者共用一个「填长文本」开关，塞一段超长中文
  看布局撑不撑得住。样式预设则摆一块**迷你画布**——底色、卡片、标题、正文、边框全走
  `var(--canvas-*)`，预设的 token 作为内联变量注在预览容器上，没覆盖到的自然回落当前默认值，
  「对比原样式」把这层变量摘掉即可前后对照。
- **画布背景跟着预设一起变**：`--canvas-bg` 画在**工作台那一列**上（`CanvasWorkspacePage` 右栏），
  只把 token 注进画布容器的话，套预设时卡片变了、画布底色纹丝不动，风格会割成两截。所以
  `useCanvasStyleVars()`（画布级预设 ⊕ 预览覆盖）由那一列与画布容器一起写成内联变量；没有预设时
  是空对象，回落 `App.css` 的 `:root` 默认值，退出预览即恢复。区域级覆盖仍写在各自节点上，
  靠 DOM 级联压过画布级。

### 媒体块与登记表

- **文件落进 app 数据目录，正文里只留一个 id**：`/` 菜单选图片 / 音频 / 视频 → 系统文件选择器 →
  Rust 把文件拷进 `$APPDATA/canvas_media/blocks/<mediaId>.<ext>`（`mediaId` = `crypto.randomUUID()`）。
  TipTap 的 `mediaBlock` 是 atom 块，attrs 只有 `mediaId` / `kind` / `ext` / `fileName`——**不存路径、
  不存 asset URL**：那是运行时按 app 数据目录现算的（`convertFileSrc`，结果按 key 缓存），写进
  `doc_json` 换台机器或换个 app 目录就全断。`tauri.conf.json` 的 `assetProtocol.scope` 因此放行
  `$APPDATA/canvas_media/**`。
- **插入是异步的**：文件选择器 + 拷贝 + 哈希跑完才知道 `mediaId`，所以 `insertMediaBlock` 命令本身
  立刻返回 true，真正的插入落在 promise 里，位置用当场记下的快照 pos（用户等选择器时还能继续打字，
  插入前要夹回文档尾防越界），插完在方块后补一个空段落让光标有处可落（同组件方块）。取消不插，
  失败走 toast。
- **`canvas_card_media`（v88）= 登记表**：`id`（即 mediaId）/ `card_id` / `hash`（sha1 hex）/ `kind` /
  `ext` / `mime` / `file_name` / `size` / `created_at`，`UNIQUE(card_id, hash)` + 一条 `(card_id)` 索引。
  **去重按内容哈希、范围是单张卡**：导入前把该卡已有的 hash 交给 Rust，命中就直接复用旧登记行、
  一个字节都不拷；不同卡各存各的——一张卡里的文件不该因为别的卡删了就跟着消失。单文件上限
  **500 MB**，超限在 Rust 侧就拒了，不拷。登记 INSERT 失败要把刚拷进去的文件删掉，别在数据目录里留垃圾。
- **回收两条线，都是「先删行、再删文件」**（行删失败会让已不在正文里的块永远回不来；文件删失败只留个
  孤儿文件，是可接受的损耗）：① `gcCardMedia`——卡片落库成功后拿 `collectMediaIds(json)` 当「还活着」
  的名单，登记表里不在名单**且建立超过 10 分钟宽限期**的行才删。**宽限期是刚性的**：TipTap 一次撤销
  就能把刚删的块还回来，立删等于撤销回来一个空壳。② `gcOrphanCardMedia`——`card_id` 已不在
  `canvas_cards` 里的行（整张卡被删了），画布挂载时扫一次，吞错。两条在非 Tauri 环境直接返回 0。
- **原生控件优先**：音视频用 `<audio controls>` / `<video controls>` 不自绘；媒体容器带 `nodrag nowheel`
  ——否则按住进度条会变成拖走整张卡、滚轮会变成画布缩放。拿不到 URL（非桌面）渲「媒体不可用」、
  `onError` 渲「文件缺失」，都只坏这一格而不是整张卡（同组件方块的容错口径）。

### 大纲智能呈现

- **职责拆分**：`revise_outline` 只修订 v90 语义大纲；外部 Codex 先用 `read_outline` 取得完整大纲，
  再调用只读的 `inspect_canvas_presentation` 取得大纲版本、Catalog、画布状态和锁，然后提交完整 `PresentationPlan` 给
  `present_outline`。对外 MCP 当前共 9 件工具，其中 6 件只读；项目级
  `.agents/skills/reading-outline-to-canvas` 只指导外部工作流，Reading 内置 Agent V2 不加载它。
- **语义映射**：一级议题 → 区域，二级观点 → 卡片标题，三级材料 → 卡片内的基础富文本块或组件块。
  `general`、`chronology`、`comparison`、`hierarchy`、`matrix`、`process`、`spatial` 七类内置模板都
  有真实 `evaluate` / `render` 运行时；专用模板约束不满足时程序返回 `rejected`，由 AI 按 Catalog
  声明的 `general` fallback 重新规划，程序不静默改 Plan。
- **增量与稳定身份**：v91 binding 记录 region / card / block 的托管关系；生成的 TipTap 顶层块带
  `presentationBlockId`、`presentationBlockKey` 和 `outlineNodeIds`，组件块再带组件 ID / 版本。
  用户自己新增的块没有 `presentationBlockId`，对账器不会认领或覆盖。重复应用同一 Plan 幂等。
- **卡片允许编辑**：大纲生成卡片不再整卡只读，标题和正文都能正常编辑。用户修改会由当前值与最近
  AI 基线比较出来，并按 title / layout / presentation / content / component_data 分别保护；布局锁与
  呈现锁也各自独立。
- **冲突零写入**：Plan 与用户修改或锁重叠时返回稳定的 `needs_decision`，整批不产生部分写入。只有用户
  在当前指令中对精确目标预先授权，或根据返回冲突明确裁定后，才可覆盖对应属性；若提交前版本变化，
  CAS 使整批回滚并要求重新检查。
- **旧投影已脱离生产链路**：`src/services/outline/projector.ts` / `projectionHook.ts` 仍留在仓库供历史
  测试直接覆盖，但 OutlineView 回滚 / 删除和 `revise_outline` 都不再调用它们。
- **材料出处仍可跳原文**：带 `sourceRef { chunkId }` 的块由 `CanvasInner.handleSourceRefClick` 解析成
  Citation；chunk 已失效时提示用户而不是静默失败。

## 约束

- **节点对象位置不变就复用缓存**（`cardNodeCacheRef`）：打字每 800ms 落一次库，`cards` 数组随之换
  身份；不缓存的话每轮都造出新节点对象，xyflow 会清掉全画布的测量值反复重测，卡片自己也跟着白重渲。
- **卡片的 `data` 里只放 `cardId`、几个布尔量与回调**，正文与标题的事实源在卡片自己的编辑器里。塞进
  `data` 会让每次防抖落库都把内容灌回编辑器、光标当场跳回开头。同理，卡片挂载时只从 store 读一次
  初始值。往 `data` 里加新字段（如 `collapsible`）必须同步加进节点缓存的比较条件，否则缓存永远命中、
  新值送不进画布；回调则必须是稳定引用（`useCallback` + ref），否则缓存永远 miss。
- **回调走 ref 而不是闭包**：编辑器只在挂载时创建一次，`/` 菜单 handlers 与组件方块 host 若直接传函数，
  首帧闭包会被永久钉死在插件里（后续 setState 全打在旧闭包上）。
- **scope 用 primitives 做 memo 依赖**：父层 inline 的 scope 对象每帧换身份，直接进依赖数组会反复重载。
- **eslint 门禁仍在**：根 `eslint.config.js` 里那条规则作用域就是 `src/components/ConversationCanvas/**`
  （`react-hooks/exhaustive-deps` warn + `rules-of-hooks` error）。tsc 抓不到依赖数组抄漏（陈旧闭包），
  改这个目录后须 `pnpm exec eslint` 确认没有新的 "missing dependency"。
- 颜色只取 `--canvas-*` token（见 design-spec §1.7），禁止混用全局灰或裸色号。
- 「坏值当没有」的容错纪律贯穿三层：`doc_json` 解析失败当空文档、`fields_json` 脏值当没声明字段、
  `scope_kind` 脏值回落 `book`、快照里没有组件体时只坏那一格（`comp-block-broken`）而不是整张卡崩掉。
  模板这条线同理：`params_json` / `slots_json` 解析不出来当空（`{}` / `[]`）、坏的参数声明当没声明、
  `chrome()` / `secondary()` 抛错当没有（装饰塌了不该连骨架一起不显示），但 `layout()` / `skin()`
  抛错要**上报**——那是区域的主体，只能显示成标题条下方一行红字，改回参数或代码就能救回来。
- **`templateEngine.ts` 不许 import 任何组件文件**：它要能原样搬进 Worker 跑。所以卡片尺寸这类常量
  在引擎里自带一份（`CARD_METRICS`），组件那侧的 `WRITING_CARD_*` 与它对齐但不互相依赖。
- **`canvasRegionStore` 不读 DOM**：皮肤要的 `--canvas-*` 值由画布经 `setTokensProvider(readCanvasTokens)`
  装进去，没装就是空对象（测试环境即此路），store 里一行 `document` 也没有。
- **渲染是异步的，结果按 seq 丢**：每块区域一份 `renderSeq`，连着拖参数滑块时先发的请求可能后回来，
  只有最后一次发起的能写回 `render`。
- **区域内部的 z-index 压不过卡片节点**：卡片是 RF 的兄弟节点（`zIndex: 3`），区域内部再怎么调层级
  也盖不住它。所以槽位工具条与标签一律放在**槽位上沿之外**（`top:-26px` / `-24px`），标题条同理浮在
  区域上沿之外——把 chrome 放进槽位框里必被卡片盖住。

## 待决项

- **「收起的卡片」没有兜底列表入口**：收起卡只能从引用处点开，画布上没有一处能列出「这个范围里所有
  收起的卡」；卡头也还没有反向引用入口（「谁引用了我」）。两条都留到引用那条线的第二批。
- **引用连线只有一种样子**：没有标签、没有方向标注、没有端点编辑，同一对卡之间的多处引用只画一根线。
- **点卡内容进编辑，光标恒落文末**（`editor.commands.focus('end')`），没有按点击位置定位。
- **新建卡片不避让**：双击落点就是卡片左上角，与既有卡片重叠也不挪；空画布的按钮固定建在 (0,0)。
- **媒体块只做到「插入 + 播放」**：没有尺寸调节 / 对齐 / 题注，入口也只有 `/` 菜单的文件选择器
  （拖进来、粘贴进来都不认）。去重范围钉死在单张卡，同一个文件插进两张卡就是两份；数据目录里若因
  删文件失败留下孤儿文件，也没有一处「拿登记表反查全盘」的清理。
- **组件方块 iframe `pointer-events:none` 的取舍**：换来「滚轮/点击穿透给卡片」的一致手感，代价是
  组件内部的按钮、输入一律点不动，数据只能从「编辑数据」表单单向流进去。要不要给某类组件开口子未定。
- **`present_outline` 只能选既有资产**：它可以用 Catalog 中真实可执行的模板和组件呈现大纲，不能
  在同一次调用里创建或修改资产；造新资产走的是另一条路——AI 送审、用户在「我的资产」面板裁定。
- **弯曲路径 + 沿线拖圆点还没做**：契约已经能承载（路径当 `params` 存、每站给一个比例 `t`），
  缺的是宿主侧「在皮肤上拖控制点」的交互。
- **槽位还不能是「一小块自由区」**：现在一个槽只放一张卡，放不下「这一格里随便摆三张」。
- **皮肤与骨架没解耦**：`layout` 与 `skin` 绑在同一段代码里，换个配色也得整段改；拆开之后才谈得上
  「同一套骨架换皮肤」。
- **资产不能分享**：库是本机的，导出 / 导入 / 分享一份模板或组件都没有入口。
- **槽位工具条没有 portal 到 viewport 层**：靠「摆在槽位外沿」躲卡片，区域边缘的槽位工具条可能被相邻
  卡片压住一角。真解法是像 `/` 菜单那样 portal 出去按屏幕坐标定位。
- **审核预览的长文本对内置模板看不出效果**：七类内置模板的 `skin()` 都只画骨架、不渲槽位标签
  （标签显示在宿主的槽位层，预览里没有），所以「填长文本」实际只影响 `layout()` 拿到的输入；
  对自己渲标签的 AI 自制模板才看得见。要真看清得把宿主的槽位层也搬进预览。
