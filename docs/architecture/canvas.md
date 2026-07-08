# 研究画布（ConversationCanvas）

> 最后核实：2026-07-08 · 依据：**子话题详情页改版（feat/canvas-detail-toc-dock） + 复审返工修复**：核心改动①去顶部栏（返回 + 标题 + ✕），改为浮动药丸（左上「← 返回画布」、右上「大纲」仅主题镜头）；②标题下沉为页内大标题（徽章+22px+12px灰提示行，滚动区内、卡片之上）；③大纲三档停靠（新 hook `useDetailDockState` 按容器宽度自适应、新组件 `DetailOutlineRail` 承载三态：full/tight 的停靠 rail 无 chrome 直接排灰底、none 降级为 absolute in page 浮层+中央提示药丸）；④单书镜头零改变（左侧子树列保留）；⑤CanvasWorkspacePage 拆自动弹浮层 effect，条件改为 `detailClusterId == null` 时才渲 OutlineFloat。返工修复：①useDetailPanel.ts 的 Esc 监听加 `!e.defaultPrevented` 检查（与浮层 capture+preventDefault 级联协调）；②DetailOutlineRail 降级浮层改为 absolute in page（right-4 top-16）而非 portal to body，仅点外关闭层 portal；③拆 tocOpen → tocOpen（rail 收合）+ overlayOpen（浮层），「大纲」药丸按档位处理；④currentId 变化时自动关浮层（「点选即关」）；⑤rail 顶部加 pt-14 让位药丸；⑥tight 档间距收紧 gap-11→gap-[26px]；⑦药丸图标换 ListTree 的 lucide 图标（去 emoji）。 · 前一轮：**详情页「添加内容」整卡变空白修复（fix/card-member-fork-blank）**：根因 = 主题镜头页内编辑书锚 card 节点走 BEV-172 fork，副本 `clusterId=null` 而 card 渲染全按簇成员过滤 → 整卡内容消失且落库不愈；修法 = updateNodeContent 的卡类豁免把 `'card'` 哨兵一并纳入（`sectionArch != null` 即就地编辑原书节点）；removeNode 的 exclude 豁免**有意维持排除 'card'**（删除穿透原书破坏性大，项目内隐藏语义自洽），两处口径自此不同（见 archetype 条目）。 · 前前轮：**详情页「进出进」回归 · 第一步（产品拍板：就地展开与浮动阅读面板两方案真机验证均不成立，阅读收敛回详情页——文档级内容需要整列宽度，深读本就是模式切换）**：①三入口统一 `setDetailClusterId`——卡头 chevron（useCanvasNodes card 分支 `handleOpenDetail(c.id)`）、子簇胶囊（恒胶囊，含遗留 isChild 分支）、大纲点击（OutlineSidebar handleNavigate 撤掉「就地展开+聚焦」回 setDetailClusterId）；`useDetailPanel`/`SubtopicDetailPanel` 整套复活（原「已退役暂留」注释作废）。②**就地展开退役**：`isCardStack` 单点判定去掉 cardExpanded 分支（子簇恒胶囊）；card 卡堆渲染/估高（cardSizeOf）恒按折叠、islandCollapse 全部子簇折叠——cardExpanded 列废弃不删，存量 true 不再影响渲染；岛尺寸不再动态暴涨（岛间重叠矛盾消失，PR3 避让不再需要）。遗留顶层 8 版式完整卡保留自身收展（存量不折腾）。③**第二步·页内编辑（同日完成）**：`canvasNodeSections` 新增 `CanvasNodeEditContent`（详情页可编辑件，与画布卡同一套编辑语言：字段双击 EditableText、积木 SectionEditor 就地增删改、底部 AddSection 加块，onSave 对齐 onSaveNode 契约）；`AddSection` 自 CanvasNode 搬入 canvasNodeSections（画布卡与详情页共用，防循环依赖）；SubtopicDetailPanel 新 props `onSaveNode`/`onSaveClusterTitle`（缺省只读→策展模式），顶栏标题双击改名；CanvasInner 传 handleSaveNodeInline/handleSaveClusterTitle。'card' 簇编辑面完整回归。 · 同分支底下：**画布交互/视觉改版 PR2（布局与数据批次，feat/canvas-ux-p2）**：①**岛间横向优先装箱**（`packIslands`）：行宽由「每行 ≈ √n 个」方形目标改为按目标宽高比 2.4 从自动岛总面积推算——横向铺满才换行，修「岛从上往下排成一条」；纯函数确定性不变，pin/已落位岛照旧作固定障碍。**只影响新建岛与整理后重排**（岛一旦落位即 fixed，存量画布不动）。②**岛内两列流式**（`layoutInterior`）：根块 ≥4 且全为窄块（宽 ≤ CARD_NODE_W，无横向子簇树）→ 贪心分两列（放较矮列、保输入顺序），列/行间距 16；含宽树块的岛维持单列竖排（gap 仍 TREE_GAP.row）。③**布局位移 300ms 过渡**（canvas.css `.react-flow__node` transition transform，标准缓动）：整理/展开收起 reflow 不再瞬移；`.dragging` 禁用、reduced-motion 降级；已知取舍：RF 连线由状态直算不随 CSS 过渡插值，动画期间边先行就位。④**整理可撤销**：canvasStore 新增 `restoreIslandSnapshot(islands, assignments)`（删整理新建岛 → 按快照原样重建旧岛〔id/名/位置/锁不变〕→ 恢复顶层簇归属 → loadScope 重读）；`useIslandLayout.handleRegroup(silent?)` 整理前快照、成功后弹 8s「撤销」toast；冷启动兜底自动建岛 silent 不弹。⑤**群岛分支展开卡 z 抬升 1000**（验收反馈修复）：原群岛装配分支所有卡恒 z=3、「展开抬 1000」只存在于聚焦/游离分支 → 岛间重叠时邻岛胶囊盖在展开卡上；现 card 卡堆（expanded）与遗留结论卡（cardExpanded）两处补齐同约定。注意这只医「压脸」不医「重叠」——岛位置冻结 vs 岛尺寸动态增长的结构矛盾（长高的岛压住下方冻结岛）留 PR3「岛间避让+收起回弹」解决。 · **Agent 面板（ChatPanel）交互/视觉重设计**（回合骨架/容器分层/动作显性化/规范收敛，详见「对话 → 落卡」一节 ChatPanel 条目）· 前一轮：**PR1（低风险批次，feat/canvas-ux-p1，已合并 #427）**：①**浮层关闭一致性**——TopicNavigator 关闭层 `createPortal` 到 body（根因：顶栏居中容器 `-translate-x-1/2` 的 transform 把 fixed 后代包含块改写为自身，「全屏」关闭层实际只有顶栏中间一小条）+ Esc 关闭；OutlineFloat 补同款点外关闭层 + Esc；两者 capture 阶段 `preventDefault`，画布 Esc 级联经 `defaultPrevented` 让行。②**Esc 逐级退出**（useCanvasKeyboard 新增，级联逻辑在 CanvasInner.handleEscape）：快捷键小抄 → 右键菜单 → 改关系选择器 → 边信息卡 → 框选选中集 → 节点/簇选中；删簇 Dialog 开着时让 Radix 自理。③**顶部「框选/整理」工具条退场**：boxSelectMode 删除（框选=Shift+拖拽 RF 默认、平拖恒平移）；「整理」下沉右键菜单（新建节点/整理·重新分组/回到全览 + 尾部提示行）；框选 ≥2 游离节点浮出底部中央「成簇 ⏎」chip；缩放药丸尾部 ? 弹快捷键小抄（状态 shortcutsOpen 归 CanvasInner）。④**视觉收敛**：岛轮廓 2px 虚线+4% 底 → 1px 实线(accent 16% 混入)+7% 底、岛名 14px semibold；`rounded-[14px]` 任意值收敛 rounded-xl；簇标题 12→13px、遗留结论卡卡头 11→13px；关系边/簇线加 `interactionWidth: 14`、label 底改卡片底+描边、圆角 8；新增 `canvas.css`（边 hover 转钴蓝，RF 内联样式须 !important，限定 .selectable）。⑤**空状态**CTA 按 Agent 面板状态切换（验收反馈）：面板开着（默认态）→「新建节点」；用户手动收起 → 才给主 CTA「打开研究助手」（新 prop `onOpenAgent` 三层透传，CanvasWorkspacePage 仅在 `!agentOpen` 时传入，缺省即回退新建节点分支）。⑥**拖岛=隐式固定**：onNodeDragStop 岛分支落库恒 `positionLocked=true` + sonner action toast「撤销固定」（原「拖动≠钉住」会被下次整理打散）。PR2（横向装箱/岛内两列/布局动画/整理撤销）另批。 · 上一轮：**退役详情页「进出进」——改为就地展开 + 大纲点击聚焦**：①canvas 点子簇胶囊由「开 SubtopicDetailPanel 详情页」改回「就地展开」(`onToggleExpand`→`cardExpanded=true`→`isCardStack` 渲成卡片堆，邻居不动)；②左栏「大纲」点节点由「开详情页」改为「就地展开该簇 + 画布平移聚焦定位」(OutlineSidebar `handleNavigate`：`setClusterExpanded(true)` + 新增 store 动作 `requestFocusCluster` 置 `pendingFocusClusterId` + `setActiveClusterId`)；③`useCanvasViewport` 可读聚焦 effect 修 'card' 簇不飞的两处：**放行守卫**（`islandLayout.pos.has(id)` 即视为已摆放——群岛簇 DB 常 0,0 未锁定，原守卫误判「未摆放」直接 return、镜头永不飞）+ **坐标回退**（`getNode(clusterId)` 取不到→用 `islandLayout.pos.get(cluNodeId(id))`）；OutlineSidebar `handleNavigate` 先 `await setClusterExpanded` 再 `requestFocusCluster`，飞到「展开后」的卡中心。两入口都不再 `setDetailClusterId` → `detailClusterId` 恒 null、`SubtopicDetailPanel` 不再渲染（组件与 useDetailPanel 暂留承载 activeClusterId 同步，待大纲改造清理）。 · **画布导航改版步骤 5 + 合并改版**（读/聚焦解耦 useBookScope〔openReader/toggleFocus/clearFocus/closeReader〕；顶栏「主题切换」与「书聚焦 chip」两下拉合并进单个 `TopicNavigator`〔上段本主题的书含阅读/靶心、下段切换其他主题；聚焦时旁挂「只看《X》✕」药丸〕；`BookSpineDock`/`CanvasScopePill`/`BookScopeMenu` 退役、书行抽 `BookScopeRow`；删画布左上「主题·研究」浮标；CanvasWorkspacePage 瘦身 436→292，抽 ReaderDrawer/AgentPanel）**合并 main**：对话 Agent 跨书检索二期（多书无 focus 默认跨书作答 + citation.bookId 跳对书）+ 研究范围情境一期（CanvasWorkspacePage 组装 researchScope → AgentPanel → ChatPanel → bookCtx.scope）+ 'card' 子簇恢复 BEV-295 胶囊下钻 + 详情面板统一卡片（isCardStack）+ BEV-297 全部集成 + 修空岛竞态 + 修簇撑出岛外/竖排重叠 + card 卡头改渲话题标题(cluster.title)、折叠隐藏摘要 + 卡头统一胶囊（方案A：钴蓝淡描边、CARD_NODE_W 340、标题 14px） · 活跃开发区（ConversationCanvas 热区）

## 在哪里

入口 `src/pages/CanvasWorkspacePage.tsx`（左阅读面板 + 中画布 + 右 ChatPanel）；阅读/聚焦状态由 `useBookScope` hook（`src/pages/CanvasWorkspacePage/useBookScope.ts`）管理。

> **画布工作台外层叠加（导航改版步骤 5，均在顶栏/页面壳、零改 ConversationCanvas 内部）**：
> - `WorkspaceTopBar`（顶栏主体）：返回 + 中间 `TopicNavigator`（合并后的唯一导航控件）+ 右侧 Agent 开关
> - `TopicNavigator`（合并版，仅主题镜头）：主题标题 chip + 合并下拉【上段「本主题的书」：`BookScopeRow` 每行「阅读」(openReader)/「靶心」(toggleFocus) 两独立按钮，互不触发｜下段「切换到其他主题」：点=横跳画布】；聚焦时标题旁按需冒「只看《X》✕」药丸（onClearFocus）。下拉关闭层 `createPortal` 到 body（顶栏居中容器的 transform 会困住 fixed 后代，PR1 修复）+ Esc 关闭。**其他主题只作切换入口不展开其书**——靶心聚焦的是当前加载的画布，未加载主题的书无法聚焦
> - `BookScopeRow`（新增）：「本主题的书」单行（封面+进度+阅读+靶心），供 TopicNavigator 复用
> - `OutlineFloat`（保留）：画布列右上开关 + 浮层，内渲复用 `OutlineSidebar`，与阅读并存，仅主题镜头。详情页打开时（detailClusterId != null）不渲（改由详情页内 DetailOutlineRail 接管大纲导航）
> 
> **读/聚焦解耦**（步骤 5）：`useBookScope` 提供 `openReader(id, seekMs?)`（仅改阅读态） / `toggleFocus(id)`（仅改聚焦态） / `clearFocus()` / `closeReader()`，互相独立。原「阅读即聚焦」的 onReadBook 与 handleCloseReader 已删除。聚焦效果本体仍是 `useCanvasData` 的 `dimOpacity`（其他来源降 0.32）。**大纲**：主题镜头不自动弹浮层（effect 已删），改由详情页内 `DetailOutlineRail` 三档停靠提供导航（原 BEV-268 左栏 `leftTab` 双 tab 已退役）。

画布本体 `src/components/ConversationCanvas/`（基于 @xyflow/react）：

| 文件 | 职责 |
|---|---|
| `index.tsx` | 仅 ReactFlowProvider 外壳 + 对外导出（23 行）。切换范围时以 scope key 整树重挂 |
| `CanvasInner.tsx` | 编排组件（~540 行）：store 选择器 + 视图态 + 12 个子 hook 布线 + 点击/框选/成簇处理 + 主 JSX（详情面板/面包屑/header chip/ReactFlow/浮层） |
| `CanvasOverlays.tsx` | ReactFlow 之上的浮层 chrome（纯展示、props 注入）：缩放药丸（含 ? 快捷键小抄）/成簇 chip/去重条/curate 条/右键菜单（新建节点·整理·回到全览）/边信息卡/关系选择器/删簇弹窗。原「框选/整理」工具条已退场（PR1） |
| `constants.ts` / `types.ts` | NODE_TYPES/reanchor/UNASSIGNED_ISLAND · Props/CuratePicks |
| `hooks/` | 按领域拆分的 12 个单职能 hook（下表） |
| `ConclusionCardNode.tsx` | 结论卡（新式节点聚合，~1040 行，目录内最大文件）：8 种版式、递归子卡、编辑模式 ✎（BEV-294 PR6） |
| `CanvasNode.tsx` / `ClusterGroupNode.tsx` | 要点节点 / 簇包围盒 |
| `IslandRegionNode.tsx` + `canvasIslands.ts` | 群岛分组软轮廓与装箱（BEV-271/272）；PR2：岛间横向优先（宽高比 2.4 推行宽）+ 岛内窄块 ≥4 分两列 |
| `HierarchyNodes.tsx` + `canvasTree.ts` + `SubtopicDetailPanel.tsx` | 多级簇树与详情页（BEV-259/295；进出进回归后为唯一阅读/编辑容器——onSaveNode/onSaveClusterTitle 传入即页内可编辑）；详情页改版：去顶栏、标题下沉、浮动药丸两颗、集成 DetailOutlineRail 三档停靠（286 行）；tight 档间距 26px、rail pt-14 让位药丸 |
| `DetailOutlineRail.tsx` | 话题详情页大纲 rail（新，109 行）：三档响应式停靠，full/tight 时 sticky rail 无 chrome 排灰底（width 过渡 280ms 缓动），none 时 absolute in page 浮层（right-4 top-16，不 portal）+ 中央提示药丸；currentId 变化自动关浮层；内渲 OutlineSidebar（零改）；Esc 关（capture+preventDefault）；tocOpen/overlayOpen 双 state 分别控制 rail/浮层 |
| `hooks/useDetailDockState.ts` | ResizeObserver 自适应容器宽度（新，58 行）：DOCK_FULL=972 / DOCK_TIGHT=770 阈值，输出三档 'full'|'tight'|'none' |
| `canvasNodeSections.tsx` | 积木元数据/工厂 + SectionEditor + SectionBlock + 详情页阅读件 CanvasNodeReadContent / 可编辑件 CanvasNodeEditContent + AddSection（画布卡与详情页共用） |
| `OutlineSidebar.tsx` + `canvasOutline.ts` | 大纲结论投影派生视图（BEV-268/295）；导航改版后由 `OutlineFloat` 渲成画布右上浮层（原左栏「目录/大纲」双 tab 退役），组件本身零改动 |
| `OutlineFloat.tsx` | 大纲画布右上浮层壳：开关按钮 + 限高滚动容器内渲 `OutlineSidebar`，受控 open/onToggle，与阅读并存；点外部（portal 关闭层）/Esc 均关。详情页打开时（detailClusterId != null）由上层条件不渲（大纲改由页内 DetailOutlineRail 承载）|
| `canvas.css` | 画布专属样式（Tailwind 覆盖不到的 RF 内部元素）：边 hover 转钴蓝（!important 盖内联、限 .selectable）；节点布局位移 300ms 过渡（.dragging 禁用、reduced-motion 降级，PR2）；颜色只取 `--canvas-*` token |
| `BookScopeRow.tsx` | 「本主题的书」单行（封面+进度+「阅读」「靶心」两独立按钮，分别调 openReader / toggleFocus，互不触发）；供 `TopicNavigator` 合并下拉复用 |
| `RelationPicker.tsx` / `CanvasInfoCard.tsx` | 已有边「改关系」选择器（拉线判不到关系时的回退弹窗已移除，BEV-297）/ 节点边浮层信息卡 |
| `canvasLayout.ts` / `canvasMergeView.ts` | 几何工具 / 软合并去重渲染（BEV-202） |

### hooks/ 子 hook（CanvasInner 布线，改画布逻辑先定位到对应 hook）

结构重构、零行为改动。CanvasInner 只保留 store 选择器、视图态、点击/框选处理与主 JSX，重逻辑下沉到 hook。

| hook | 职责 |
|---|---|
| `useCanvasData` | 派生表：nodeById/clusterById、BEV-204 合并折叠视图、BEV-260 来源调色板 + 聚焦降透明 |
| `useCanvasNodes` | rfNodes：群岛概览 / 钻入聚焦 / 游离节点三模式装配；**两层 memo**（第一层 baseNodes 结构装配仅依赖数据，第二层 rfNodes 轻量应用选中/高亮状态浅拷贝），避免每次选择变化都全量重算。**两层字段契约**：第二层按 `data.clusterId` 做「选簇→联动亮」比对，第一层只给 card 簇成员与群岛簇 pill 装配该字段（聚焦子节点/子簇 pill/游离节点不装配、不因选簇而亮）；比对须判 `clusterId != null`，防未选中时 `null === null` 全亮。**父子顺序契约集中在组装处** |
| `useCanvasEdges` | rfEdges + nodeCenterById/resolveHandles（空锚点实时算朝向，建 clusterId→nodes Map 去 O(N×C) 平方复杂度）+ flipEdgeAnchors 翻边（失败 toast 用户可感知）；BEV-297：概览放行两端皆 'card' 成员节点的关系边（其余仍不画），'card' 父子树枝边端点重定向到卡头节点 |
| `useConnectLogic` | onConnect（RAG 判关系 / 簇朴素线；判不到关系/出错/跨书直接落无关系普通线，不弹选择器）+ onConnectEnd 拖出建点 + 删改边 + 两态（pendingEdge/editRelEdgeId） |
| `useCanvasViewport` | 首帧 fitView / 可读聚焦镜头 / 高亮 / BEV-211 面板改宽补偿 + onNodeDragStop 拖拽落库（拖岛=隐式 pin：恒置 positionLocked=true + 撤销 toast，PR1） |
| `useIslandLayout` | BEV-274 群岛聚集/装箱/pin/落位/整理 + regrouping 态。PR2：`handleRegroup(silent?)` 整理前快照岛行+顶层簇归属 → 撤销 toast 调 store `restoreIslandSnapshot` 回滚。**冷启动兜底分岛 effect**（老平铺画布首进群岛才批量建岛）：守卫加 `pendingPlacementIds.size > 0 → 让路`——否则落第一张卡时「岛数仍 0、已有顶层簇」会与落位链抢建同名岛、剩一个 0 簇空壳 |
| `useCardEditing` | 结论卡/节点编辑落库（保存失败/节点被删 toast 用户可感知）+ 新建（createNodeAt / 卡内保存 / 删节点 / 改簇名） |
| `useDetailPanel` | 详情页（**进出进回归，复活**）：handleOpenDetail/detailView/Esc 关闭/activeClusterId 同步；入口=卡头 chevron+子簇胶囊+大纲点击；detailView 对 'card' 簇出 cardNodes（CanvasNodeReadContent 只读渲染）、遗留 8 版式出 ConclusionCard readerData |
| `useDeleteCluster` | 删簇二次确认状态机 + 跳过偏好（requestDeleteCluster / handleConfirmDelete） |
| `useSourceNavigation` | 溯源/看原文/追问（handleReadOrigin / handleAskFollowup / handleJumpToSource） |
| `useFocusCluster` | BEV-260 钻入聚焦 focusClusterId + focusLayout（**仅 pill 点击触发**：clusterTitleNode → setFocusClusterId；'card' 胶囊不走此路，改就地展开）|
| `useCanvasKeyboard` | Del/Backspace 删簇删节点、Enter 成簇、Esc 逐级退出（级联在 CanvasInner.handleEscape；defaultPrevented 与顶栏下拉/大纲浮层协调） |

> 工程约束：本目录配 `eslint.config.js`（仅 `react-hooks/exhaustive-deps`，scope 限本目录）作拆分门禁——
> tsc 抓不到 useCallback/useMemo 依赖数组抄漏（陈旧闭包），改 hook 后须 `pnpm exec eslint` 无新 "missing dependency"。
> 穿 hook 边界的稳定 useState setter 显式列入消费方依赖数组（恒稳定 → 行为不变）。

## 数据模型

层级：**岛 island → 簇 cluster（=一张结论卡，可多级）→ 节点 node（卡内要点行）→ detail_json（sections + 递归 subCard，最多 3 层）**。类型定义集中在 `src/services/canvasService.ts`（CanvasCluster / CanvasNode / CanvasEdge / CanvasIsland / NodeDetail / NodeSubCard / CanvasArchetype / NodeOrigin）。表见 [data-model.md](data-model.md)。

- 锚点多态：`book_id XOR project_id` 恰一个非空（单书画布 vs 项目全景）。按镜头拼列名的 SQL 一律取自 `canvasService` 模块级 `SCOPE_COL` 运行时映射表（闭合 as const，非纯类型注解），禁止改为动态来源。
- **archetype（BEV-297 起）**：AI 落卡恒写哨兵 `'card'`（统一卡片模型：簇=纯容器，一卡一节点，成员节点渲 CanvasNode）；7 个版式值全部为遗留（不再生成，存量照常渲染）；null = 旧图簇。**`'card'` 簇节点在项目镜头的 BEV-172 口径（详情页空白页修复后两处「有意不同」）**：**编辑不 fork、就地落原书节点**（canvasStore.updateNodeContent 豁免含 'card'——fork 副本 `clusterId=null`，而 card 渲染全按簇成员过滤，fork 一次 = 整卡内容凭空消失且落库不愈）；**删除仍走 exclude**（removeNode 豁免仍排除 'card'：项目内隐藏、原书不动、可撤销——删除穿透原书破坏性更大）。
- **'card' 簇渲染（BEV-297 / PR3）**：群岛模式装配分支在 `useCanvasNodes`（排在遗留 conclusionCard 分支之前）——成员节点按 orderIndex 竖排渲 CanvasNode；展开/折叠走簇级 `cardExpanded`（与结论卡同一持久化开关）；布局槽位由 `useIslandLayout.cardSizeOf` 的 'card' 分支经 `canvasLayout.estimateCanvasNodeSize`（逐块保守估高）计算；单节点卡删节点=删簇（走确认）。**卡头渲「话题标题」而非结论（短标题卡口径）**：`useCanvasNodes` 只给**卡头**（orderIndex 最小成员）装 `cardTitle=cluster.title`＋`onSaveCardTitle`（双击改标题落 `updateClusterTitle`，不写结论 `label`）；`CanvasNode` 据 `data.cardTitle != null` 判定卡头——卡头渲 `cardTitle`（多行、静止态 `line-clamp-3`）、**折叠态隐藏摘要**（`showSummary=!isCard||expanded`），展开态才显示「摘要＋积木」；**结论(`node.label`)不再上卡**，仅详情面板可见。多成员卡的非卡头（整合保留的用户板块）不装 `cardTitle` → 维持旧渲染（结论头＋常驻摘要）。**卡头视觉（方案A 统一胶囊）**：card 分支去圆点、去左钴蓝色轴，改钴蓝淡描边（`color-mix(accent 22%, node-bd)` 内联）、圆角 14px、标题 14px、chevron 用钴蓝；宽度由 248/272 统一加宽到 **340**（`CARD_NODE_W`，折叠/展开同宽免跳宽；存量节点仍 248/272）。子话题胶囊（`ConclusionCardNode` capsule 分支）同步去「子话题」`ChildBadge`、圆角对齐 14px、字色转 body，与卡头成同一套胶囊语言（展开态完整子卡 `data.isChild` 处的徽章保留）。**估高对应双口径**（`estimateCanvasNodeSize(node, expanded, title?)`）：传 `title`（卡头）→ 折叠只按话题标题行数（封 3 行）、无摘要，展开加摘要＋积木；缺 `title`（非卡头/存量）→ 旧口径复用 `estimateCollapsedSize`（结论标题多行＋摘要）＋展开积木。卡头/岛装箱/竖排堆叠三处共用同一 `estimateCanvasNodeSize`，卡变矮时几何一致（连线走 `islandLayout.pos`，随之跟上）。父子 'card' 簇以群岛树枝边相连：卡片堆无 `clu:` 容器节点，`useCanvasEdges` 把树枝边端点重定向到卡头节点、把手换 CanvasNode 的 'right'/'left'（下方兜底翻 'bottom'/'top'）。**'card' 子簇（子话题）折叠态渲胶囊**（点击 → **就地展开** `onToggleExpand`→`cardExpanded=true`→`isCardStack` 变真 → 渲成卡片堆、邻居随岛布局reflow 不动；再点卡头 chevron 收回胶囊）：是否渲卡片堆由 `canvasTree.isCardStack()` 单点判定——渲染（useCanvasNodes）、布局占位（cardSizeOf）、连线端点（cardHeadByCluKey/cardMemberIds）三处共用，改判定只改这一处。**大纲点击**该子簇 → `setClusterExpanded(true)` + `requestFocusCluster`（画布平移聚焦到展开态，见 useCanvasViewport 可读聚焦 effect 的 'card' 坐标回退）。已知留白：落位「识别中」loading 不在卡上显示。
- **提炼落卡（BEV-297）**：`cardExtractService` 输出 `{topic, conclusion, summary, blocks}`；落库 topic→cluster.title、conclusion→node.label、summary+blocks→detail_json；cluster.headline/loopNote 与 node.slot/order_index 停止写入（废弃不删列）。撞卡 same_as 整合重写产出同一契约，target 簇整合后升级为 'card' 模型（用户痕迹板块顺延保留；遗留 subCard 内容在 CanvasNode 下不展示，仅存库）。
- 来源记账 `NodeOrigin: 'ai' | 'user' | 'user-edited'`。
- **块 id（BEV-297）**：每块积木 Section 有可选 `id`，由写入层统一补发——所有 detail_json 落库必须经 `canvasService.serializeNodeDetail()`（内部 `ensureSectionIds`），禁止手写 `JSON.stringify(detail)`。读取侧不补 id（存量 JSON 无 id 合法）；`validateSection` 白名单放行合法 id，其余未知字段照旧剥除。
- **timeline.loop（BEV-297）**：`SectionTimeline` 可选 `loop` 字段 = 链末回环说明；`CanvasNode.tsx` 只读/编辑态均渲染（`TimelineLoopNote`）。

## 关键数据流

- **对话 → 落卡**：卡片对象在调用方（`useCanvasExtract`）经 `cardExtractService`（`extractCard`/`extractCards`，DeepSeek 提炼统一卡片 {conclusion, summary, blocks}，BEV-297）先提炼好，再由 `ChatPanel/landing.ts landCard()` 直接 `canvasStore.addCluster`（原子写 cluster+单节点）落库并聚焦新卡；`landCard()` 本身不调 extract。删旧簇经 `snapshotAndRemoveStale()`（landGraph/landCard 共用）：**单次** getState 读取，同一份 stale 清单既构撤销快照也做删除（消除两次读取间集合变化 → 撤销恢复错误集合的窗口）；快照取第一个旧簇、删除清全部同源旧簇，单簇删除失败不中断流程（无跨调用事务）。**自动分岛只发生在多卡批量总结流程**（`useCanvasExtract` 里 `landCards()` + 逐一 `placeCandidateCluster()` 之后调 `regroupIslands()`），单卡 `landCard()` 不触发分岛。
  - ChatPanel 已由单文件拆为目录（对齐 ReaderPage）：外壳 `ChatPanel.tsx` + 容器 `useChatPanel.ts` + 域 hook `hooks/useChatStream|useChatScroll|useCanvasExtract` + 纯逻辑模块 `landing.ts`（landGraph/landCard/landCards 内部并发容错）、`placement.ts`（placeCandidateCluster 落位四态，注入 patchUndo 回调；判定后用最新 store 复核候选在场——「撤销此次」抢先删簇时放弃落位，BEV-298）。改落卡/落位/总结逻辑进 `useCanvasExtract` + 这两个模块。**Agent 面板重设计（2026-07-07）**：①回合骨架——用户消息改钴蓝淡底气泡（`canvas-accent-tint`、rounded-2xl、≤85% 宽，替代原「右侧细竖线」方案1；AI 保持全宽静默文档流），用户引文 chip 移到气泡外、点击展开全文；②容器分层——`AgentPanel` 恢复左发丝线、`WorkspaceTopBar` 加底部发丝线、面板标题改「研究助手」（与顶栏开关统一）+ 底部发丝线，面板三段左右内边距统一 16px；③动作显性化——回答动作条常显左对齐（「提炼到画布」淡底主按钮 + 复制 + 重新回答〔仅最后一条 assistant、未提炼时；就地清空复用同一消息 id 重跑，落库靠 `saveMessage` 按 id upsert〕），生成指示器 `GeneratingIndicator`（极光胶囊+「停止」）isLoading 全程可见——**软停止**在 `useChatStream`（llm 链路无 AbortSignal，UI 层截停：半截非空落库、为空移除占位，迟到的 onDone/onError 按截停标记丢弃），总结边界分隔线「上次已提炼到画布」（`useChatPanel.summaryBoundaryId`，与 `runSummarize('since_last')` 同源 `loadSummarizedMessageIds`）；④规范收敛——ChatInput 三处 `#3a7afe`→`--brand`、AuroraPill 改 §1.6 极光四色/12px/4s、确认弹窗 `#e5484d`→`--danger` 描边幽灵按钮、引用角标 20px 命中区、来源改书目 chips 常显（`CitationList`）；⑤情境文案——`chatUtils.chatPlaceholder/buildSuggestedPrompts` 随 `researchScope` 切口径，空状态抽 `ChatEmptyState`（主题引导+建议问题 chips 点击即发）；**无 scope（ReaderPage 单书）全部走旧文案旧行为，零回归**。
  - **对话 Agent 研究范围情境 + 跨书检索**：`CanvasWorkspacePage` 组装 `researchScope`（主题名 + 成员书单 + `focusBookId`=正打开在读的书）→ `ChatPanel` prop → `useChatPanel` 塞进 `bookCtx.scope` → `aiChatService`。多书主题下 Agent 据此路由：有 focus 锚定在读那本、无 focus【默认跨全主题检索、综合作答、逐条标出处书】、模型传 `book` 参数则收窄到某一本（二期，详见 [services-ai.md](services-ai.md) 对话 Agent 行）。跨书回答的引用带出处书 `citation.bookId`，`handleCitationJump` 据此打开【正确】那本书再经 `pendingCitationJump` 跳转高亮。
- **画布 → 对话/原文**：全部经 canvasStore 的 pending 信号（`pendingFollowup` 追问、`pendingCitationJump` 看原文跳 CFI、`pendingScrollMessageId` 滚到消息等），生产者 set、消费者 consume。
- **删除**：簇软删（is_deleted）+ 级联；节点/边硬删。

## 约束

- 编辑模式规则（BEV-294 PR6）：卡头 ✎ 切换；就地改文字；＋同级插板块 / ＋子级选版式生成子卡（灰占位直接填写，延迟落库，未填即撤）。
- 岛名 `title_locked`：用户手改后自动分组不再覆盖。
- 数据演进只用 ADD COLUMN，兼容旧 detail_json。
