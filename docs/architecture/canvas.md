# 研究画布（ConversationCanvas）

> 最后核实：2026-07-12 · 依据：**S6 收尾（BEV-339）** · UI 词汇统一（岛→簇、簇→节点；20+ 处用户可见文案）+ 撤销收编（整理走统一 user 栈，toast 按钮快捷入口）+ auto redo 隔离（G3 源无新操作不清 redo）+ 失败处理（统一文案「撤销失败：目标已变化，已跳过」）+ DOM 接线断言（4 条关键链路 vitest）+ 残留清理（selectedFreeIds compat 垫片文档化、无迁移余留）；前序：**框选体系（BEV-338 最终审定）**——一次性框选模式、选中判定、松手菜单、成簇流程、RF 集成、坐标系统一、生命周期补漏、撤销闭包修正、行数整改（拆分为 marqueeLogic + useMarqueeMouseHandler，删旧框选系统）；前序：**新建体系（BEV-337）完稿 + 终审定案**。V1 双落库收敛（service 单次 + store 纯内存）+ V2 autoRename 消费 ref 防重复进编辑 + V3 commit 双触防抖 + V4 undo 级联保护（簇无新内容才删） + V5 T3.1 真断言 + V6 死代码清理 + V7 菜单 token 改 canvas-* + V8 无超 30 行收敛。新建节点改用 handleCreateNode（createNodeAt 仅拖出）。右键菜单「新建簇」在坐标处立即建空岛进编辑态，用户命名后 title_locked=1 推撤销栈（undo=deleteIsland），未命名 Esc 静默删除。**K1 缺陷修复**：deleteEmptyIslands SQL 排除 `title_locked=1`——用户手命名空簇即使无成员也保留，自愈只回孤儿（未命名临时岛零后悔删除不到自愈）。详情见「新建体系」小节。 · 前序（2026-07-12）：**簇拖动体系（BEV-336 A+B 完结）** useCanvasDrag 编排层·useDragState/useDragInsert 状态派生·canvasDragLogic 纯逻辑·elementFromPoint+DOM祖先遍历命中检测·三区位置判定(28%-72%中段子级/边缘插入/空白顶层)·8px阈值防误触·幽灵模式冻结+徽章跟手·四种落点执行(子级/前后插入/顶层)+島id批量更新·撤销栈集成(快照+双向回放)·RF三事件挂载(DragStart/Drag/DragStop)·DragInsertLineOverlay SVG蓝线·DragGhostBadge 屏幕跟踪、前序（BEV-335/333）：**三式删除系统** T1-T3·单测（T4）：packIslands 落位修复（既有岛固定障碍+新岛初锚原位）、undo 显式删新岛（T2）、岛右键菜单（解散+硬删，T3）、5 大服务函数单测（vi.mock canvasService/env） · **统一撤销栈基础设施（BEV-333）**：命令模式闭包+双栈分离+纯内存零迁移+改名操作首期接入 · 前序（2026-07-10）：**空岛回收 fix（修「对一条回答提炼到画布后，画布上残留其它 0 簇空白岛」）**：岛无 FK 到簇，删簇从不清岛 → 删掉岛里最后一张卡就剩永久「0 簇」空壳岛（重新提炼覆盖 / 手动删卡 / same_as 并入删候选皆漏）。三层修复——① `canvasService.deleteCluster` 删簇后按 island_id 回查、该岛再无存活成员即连岛硬删（根治，覆盖 store `removeCluster` 与 `mergeClusterInto` 删候选两条路径）；② `canvasStore.removeCluster` 内存镜像同规则移除空岛；③ 新增 `canvasService.deleteEmptyIslands(scope)`，`loadScope` 加载前自愈存量孤儿空岛（落位判定中让路，防误删刚建未挂簇的新岛）。**口径**：岛↔簇从属只由 `cluster.island_id` 定，与簇锚点无关（项目镜头簇恒 book 锚），deleteEmptyIslands 子查询不得按镜头列过滤簇。（真实 DB 副本验证：4 个孤儿空岛清净、6 个非空岛与 10 簇零误伤） · 前轮（2026-07-08 真机返工二轮）：**树形干支脉络视觉对齐（BEV-305）**——单行 pill 40px 高、顶层簇间距 10px、子簇间距 8px、深度缩进 38px（宽度右边缘对齐）；站点三档视觉（一级 22px 实心钴蓝圆 + SVG 向下箭头、子级 20px 白底 2px 钴蓝圆框、叶级 10px 点带 55% 钴蓝圆框）；**站点列内置 STATION_COL=32**（22px 站点 + 10px 与卡间距）、**pill 坐标改 x=STATION_COL+depth*DEPTH_INDENT**、**站点圆心改 x=depth*DEPTH_INDENT+11**；树枝边指向子簇站点（t-left anchor）而非卡头；岛头文案改「N 簇 · M 卡」展示簇数与成员数总和；折叠簇的「+N」徽章右对齐显示隐藏后代数；布局算法修复（最后一行间距按实际深度级别，不固定顶层间距）；**卡头估高改单行定高 40px**（CanvasNode pill 视觉统一）；**槽位兜底 96→40**（树形岛 cardSizeOf）；**站点 zIndex=3**（与卡片同层）；**卡头 pill 标题色改 --canvas-body**（深墨色）。核心改动：①canvasSpine.ts：新增 STATION_COL=32、pill x=STATION_COL+depth*DEPTH_INDENT、stationX=depth*DEPTH_INDENT+11。②canvasLayout.ts：新增 CARD_HEAD_PILL=40（卡头单行定高）、estimateCanvasNodeSize 'card' 卡头折叠态返 {w: CARD_NODE_W, h: CARD_HEAD_PILL}。③useIslandLayout.ts：cardSizeOf 'card' 分支槽位兜底 96→40。④canvasSpineAssembly.ts：buildStationNodes 节点加 zIndex: 3。⑤CanvasNode.tsx：卡头 pill 标题色 --canvas-accent-title→--canvas-body。⑥__tests__/canvasSpineAssembly.test.ts：站点坐标和断言按新公式更新、zIndex 验证。⑦CanvasNode.tsx 卡头：单行 pill（整容器可点打开详情页，用 setTimeout 延迟法避免与双击改名冲突）。⑧ConclusionCardNode.tsx capsule 分支：单行 40px、移除右向箭头、「+N」徽章右对齐。⑨TreeStationNode.tsx 完全重构：depth 分支渲站点样式与周边数据流。⑩canvasSpineAssembly.ts：buildSpineEdges 改 2 参数（无 headByCluKey 重定向，直接指向站点）。⑪useIslandLayout.ts：cardSizeOf **子簇判断前置**（'card'/遗留 archetype 子簇否则落进 archetype 估高分支拿旧完整卡尺寸→站点圆点低 13px/槽位虚高），恒返 {w: CARD_NODE_W, h: CARD_HEAD_PILL}——名义宽给满、按深度收窄在 layoutSpineTree（effectiveWidth=box.w-depth*38，layoutInteriorSpine 用 spine.widths 落到块宽，子簇右缘与母簇对齐）。⑫IslandRegionNode.tsx：显示「N 簇 · M 卡」、**cardCountByIsland 在 useIslandLayout 与 topCountByIsland 同源计算**（按 clustersByIsland 岛归属统计全部簇成员、含折叠簇，单趟预聚合），经 CanvasInner 穿线给 useCanvasNodes；岛内边距 ISLAND_PAD 28→20、岛圆角 rounded-[24px]（design-spec 例外清单同步）。⑬canvasIslands.test.ts：更新断言（树枝边 target 指向 station 而非 card head）。⑭**islandCollapse 强制集合退役**（合并前评审抓的真 bug）：旧「全部子簇进 collapsedClusters」会把「点子簇站点展开孙簇」永远压回折叠（spine 布局按 collapsed||集合判定），≥3 层嵌套失效——折叠唯一事实源自此=cluster.collapsed（v46 列，站点点击切换）；islandCollapse.collapsedClusters 恒空集。⑮CanvasNode 220ms 单击定时器补卸载清理；胶囊 hiddenDescendants=0 JSX 漏渲裸「0」修复（显式 >0 判断）。 · 前轮树形干支脉络（BEV-305 PR1）：岛内多级簇渲成树形布局——每个有子簇的顶层/子簇左侧圆形站点（22px/20px），parent→child 贝塞尔边、一级站点主干直线边，展开/折叠子树（持久化到库），悬停簇卡高亮整条祖先链；折叠簇渲「+N」后代计数徽章（ConclusionCardNode 胶囊分支 + CanvasNode 卡头）；纯逻辑层 canvasSpineAssembly.ts 承载 buildStationNodes/buildSpineEdges/collectLineage/applyLineageHighlightToEdge；useCanvasNodes/useCanvasEdges 仅薄接线（≤25 行增长）；CanvasInner 添加 lineageIds state + onNodeMouseEnter/Leave 处理器；canvas_clusters 表 v46 迁移加 collapsed 列（回填按 island_id 分组，勿按 book/project——那是画布镜头非岛）。真机返工要点：①TreeStationNode 须带四向隐形 Handle（t-/s- + 朝向），否则边被 RF 静默丢弃；②'card' 簇树枝边端点必须经 cardHeadByCluKey 重定向到卡头 + 换 CanvasNode 把手 id（'left'），与旧平铺逻辑同口径；③边 type 只允许缺省(default bezier)或内置名——'bezier' 不是合法 type，未知 type 边同样被丢弃（有单测把关）；④站点圆心=min(估算盒高/2, 33)对齐卡头中心（boxSizeOf 是估算高，直接取半会下坠）、叶簇小圆点按 10px 回退半径；⑤主干边不因顶层簇 collapsed 断链、按 sortKey 排序。血缘高亮已全接线（边+卡+站点）。 · 前轮：**子簇胶囊视觉改进（两行结构显示父簇关系）**：ConclusionCardNode capsule 分支改为纵向堆叠（flex-col justify-center），第一行渲「↳ 父簇名」10px 灰字归属小行（仅 isChild && parentTitle 时出现），第二行保留原有「主题 + 右向箭头」（data.parentTitle 现成由 useCanvasNodes 传入），定高 66px 布局不动 + **详情页大纲停靠栏宽度调整（full 档 232→288px，阈值 972→1028）+ rail 恢复层级缩进(12px/级) + 簇·N 徽章 + 无子占位对齐 + 收展状态提升防丢失** + 子话题详情页改版（feat/canvas-detail-toc-dock） + 复审返工修复 + 真机验收修复**：核心改动①去顶部栏（返回 + 标题 + ✕），改为浮动药丸（左上「← 返回画布」、右上「大纲」仅主题镜头）；②标题下沉为页内大标题（徽章+22px+12px灰提示行，滚动区内、卡片之上）；③大纲三档停靠（新 hook `useDetailDockState` 按容器宽度自适应、新组件 `DetailOutlineRail` 承载三态：full/tight 的停靠 rail 无 chrome 直接排灰底、none 降级为 absolute in page 浮层+中央提示药丸）；④单书镜头零改变（左侧子树列保留）；⑤CanvasWorkspacePage 拆自动弹浮层 effect，条件改为 `detailClusterId == null` 时才渲 OutlineFloat。返工修复：①useDetailPanel.ts 的 Esc 监听加 `!e.defaultPrevented` 检查（与浮层 capture+preventDefault 级联协调）；②DetailOutlineRail 降级浮层改为 absolute in page（right-4 top-16）而非 portal to body，仅点外关闭层 portal；③拆 tocOpen → tocOpen（rail 收合）+ overlayOpen（浮层），「大纲」药丸按档位处理；④「点选即关」effect 收在 SubtopicDetailPanel（`currentId` 变化 → `setOverlayOpen(false)`，**只关不开**——初版返工把它写成 DetailOutlineRail 里依赖 dockState 的 toggle，档位切到 none 时会自动弹浮层盖卡，复审二轮改掉）；⑤rail 顶部加 pt-14 让位药丸；⑥tight 档间距收紧 gap-11→gap-[26px]；⑦药丸图标换 ListTree 的 lucide 图标（去 emoji）。真机验收修复：①OutlineSidebar 加 `variant='float'|'rail'` prop（默认 float，float 态原样、rail 态隐徽章、标题 line-clamp-2、箭头仅有子时渲、字号 12px 缩小），TreeRow 传递 variant 并根据它调整渲（缩进/字号/徽章/箭头）；②滚动结构改为外层整页滚（主题镜头时 overflow-y-auto，237 行 div 加 `detail-panel-scroll` class）、rail sticky top-0 self-start 跟随、顶部 pt-14 统一到两列组（239 行）而非分散正文列+rail；③canvas.css 新增 `.detail-panel-scroll::-webkit-scrollbar` 细滚条（宽 8px、--canvas-rule 色、hover --canvas-sum）；④**DetailOutlineRail 恒为纯受控视图，无任何自动开/关浮层的 effect**（真机修复轮曾第三次误引入 currentId+overlayOpen 依赖的 toggle effect——浮层点开即被立刻关掉，合并前复审删除；「点选即关」唯一实现是 SubtopicDetailPanel 的 `setOverlayOpen(false)` on currentId，只关不开）。 · 前一轮：**详情页「添加内容」整卡变空白修复（fix/card-member-fork-blank）**：根因 = 主题镜头页内编辑书锚 card 节点走 BEV-172 fork，副本 `clusterId=null` 而 card 渲染全按簇成员过滤 → 整卡内容消失且落库不愈；修法 = updateNodeContent 的卡类豁免把 `'card'` 哨兵一并纳入（`sectionArch != null` 即就地编辑原书节点）；removeNode 的 exclude 豁免**有意维持排除 'card'**（删除穿透原书破坏性大，项目内隐藏语义自洽），两处口径自此不同（见 archetype 条目）。 · 前前轮：**详情页「进出进」回归 · 第一步（产品拍板：就地展开与浮动阅读面板两方案真机验证均不成立，阅读收敛回详情页——文档级内容需要整列宽度，深读本就是模式切换）**：①三入口统一 `setDetailClusterId`——卡头 chevron（useCanvasNodes card 分支 `handleOpenDetail(c.id)`）、子簇胶囊（恒胶囊，含遗留 isChild 分支）、大纲点击（OutlineSidebar handleNavigate 撤掉「就地展开+聚焦」回 setDetailClusterId）；`useDetailPanel`/`SubtopicDetailPanel` 整套复活（原「已退役暂留」注释作废）。②**就地展开退役**：`isCardStack` 单点判定去掉 cardExpanded 分支（子簇恒胶囊）；card 卡堆渲染/估高（cardSizeOf）恒按折叠、islandCollapse 全部子簇折叠——cardExpanded 列废弃不删，存量 true 不再影响渲染；岛尺寸不再动态暴涨（岛间重叠矛盾消失，PR3 避让不再需要）。遗留顶层 8 版式完整卡保留自身收展（存量不折腾）。③**第二步·页内编辑（同日完成）**：`canvasNodeSections` 新增 `CanvasNodeEditContent`（详情页可编辑件，与画布卡同一套编辑语言：字段双击 EditableText、积木 SectionEditor 就地增删改、底部 AddSection 加块，onSave 对齐 onSaveNode 契约）；`AddSection` 自 CanvasNode 搬入 canvasNodeSections（画布卡与详情页共用，防循环依赖）；SubtopicDetailPanel 新 props `onSaveNode`/`onSaveClusterTitle`（缺省只读→策展模式），顶栏标题双击改名；CanvasInner 传 handleSaveNodeInline/handleSaveClusterTitle。'card' 簇编辑面完整回归。 · 同分支底下：**画布交互/视觉改版 PR2（布局与数据批次，feat/canvas-ux-p2）**：①**岛间横向优先装箱**（`packIslands`）：行宽由「每行 ≈ √n 个」方形目标改为按目标宽高比 2.4 从自动岛总面积推算——横向铺满才换行，修「岛从上往下排成一条」；纯函数确定性不变，pin/已落位岛照旧作固定障碍。**只影响新建岛与整理后重排**（岛一旦落位即 fixed，存量画布不动）。②**岛内两列流式**（`layoutInterior`）：根块 ≥4 且全为窄块（宽 ≤ CARD_NODE_W，无横向子簇树）→ 贪心分两列（放较矮列、保输入顺序），列/行间距 16；含宽树块的岛维持单列竖排（gap 仍 TREE_GAP.row）。③**布局位移 300ms 过渡**（canvas.css `.react-flow__node` transition transform，标准缓动）：整理/展开收起 reflow 不再瞬移；`.dragging` 禁用、reduced-motion 降级；已知取舍：RF 连线由状态直算不随 CSS 过渡插值，动画期间边先行就位。④**整理可撤销**：canvasStore 新增 `restoreIslandSnapshot(islands, assignments)`（删整理新建岛 → 按快照原样重建旧岛〔id/名/位置/锁不变〕→ 恢复顶层簇归属 → loadScope 重读）；`useIslandLayout.handleRegroup(silent?)` 整理前快照、成功后弹 8s「撤销」toast；冷启动兜底自动建岛 silent 不弹。⑤**群岛分支展开卡 z 抬升 1000**（验收反馈修复）：原群岛装配分支所有卡恒 z=3、「展开抬 1000」只存在于聚焦/游离分支 → 岛间重叠时邻岛胶囊盖在展开卡上；现 card 卡堆（expanded）与遗留结论卡（cardExpanded）两处补齐同约定。注意这只医「压脸」不医「重叠」——岛位置冻结 vs 岛尺寸动态增长的结构矛盾（长高的岛压住下方冻结岛）留 PR3「岛间避让+收起回弹」解决。 · **Agent 面板（ChatPanel）交互/视觉重设计**（回合骨架/容器分层/动作显性化/规范收敛，详见「对话 → 落卡」一节 ChatPanel 条目）· 前一轮：**PR1（低风险批次，feat/canvas-ux-p1，已合并 #427）**：①**浮层关闭一致性**——TopicNavigator 关闭层 `createPortal` 到 body（根因：顶栏居中容器 `-translate-x-1/2` 的 transform 把 fixed 后代包含块改写为自身，「全屏」关闭层实际只有顶栏中间一小条）+ Esc 关闭；OutlineFloat 补同款点外关闭层 + Esc；两者 capture 阶段 `preventDefault`，画布 Esc 级联经 `defaultPrevented` 让行。②**Esc 逐级退出**（useCanvasKeyboard 新增，级联逻辑在 CanvasInner.handleEscape）：快捷键小抄 → 右键菜单 → 改关系选择器 → 边信息卡 → 框选选中集 → 节点/簇选中；删簇 Dialog 开着时让 Radix 自理。③**顶部「框选/整理」工具条退场**：boxSelectMode 删除（框选=Shift+拖拽 RF 默认、平拖恒平移）；「整理」下沉右键菜单（新建节点/整理·重新分组/回到全览 + 尾部提示行）；框选 ≥2 游离节点浮出底部中央「成簇 ⏎」chip；缩放药丸尾部 ? 弹快捷键小抄（状态 shortcutsOpen 归 CanvasInner）。④**视觉收敛**：岛轮廓 2px 虚线+4% 底 → 1px 实线(accent 16% 混入)+7% 底、岛名 14px semibold；`rounded-[14px]` 任意值收敛 rounded-xl；簇标题 12→13px、遗留结论卡卡头 11→13px；关系边/簇线加 `interactionWidth: 14`、label 底改卡片底+描边、圆角 8；新增 `canvas.css`（边 hover 转钴蓝，RF 内联样式须 !important，限定 .selectable）。⑤**空状态**CTA 按 Agent 面板状态切换（验收反馈）：面板开着（默认态）→「新建节点」；用户手动收起 → 才给主 CTA「打开研究助手」（新 prop `onOpenAgent` 三层透传，CanvasWorkspacePage 仅在 `!agentOpen` 时传入，缺省即回退新建节点分支）。⑥**拖岛=隐式固定**：onNodeDragStop 岛分支落库恒 `positionLocked=true` + sonner action toast「撤销固定」（原「拖动≠钉住」会被下次整理打散）。PR2（横向装箱/岛内两列/布局动画/整理撤销）另批。 · 上一轮：**退役详情页「进出进」——改为就地展开 + 大纲点击聚焦**：①canvas 点子簇胶囊由「开 SubtopicDetailPanel 详情页」改回「就地展开」(`onToggleExpand`→`cardExpanded=true`→`isCardStack` 渲成卡片堆，邻居不动)；②左栏「大纲」点节点由「开详情页」改为「就地展开该簇 + 画布平移聚焦定位」(OutlineSidebar `handleNavigate`：`setClusterExpanded(true)` + 新增 store 动作 `requestFocusCluster` 置 `pendingFocusClusterId` + `setActiveClusterId`)；③`useCanvasViewport` 可读聚焦 effect 修 'card' 簇不飞的两处：**放行守卫**（`islandLayout.pos.has(id)` 即视为已摆放——群岛簇 DB 常 0,0 未锁定，原守卫误判「未摆放」直接 return、镜头永不飞）+ **坐标回退**（`getNode(clusterId)` 取不到→用 `islandLayout.pos.get(cluNodeId(id))`）；OutlineSidebar `handleNavigate` 先 `await setClusterExpanded` 再 `requestFocusCluster`，飞到「展开后」的卡中心。两入口都不再 `setDetailClusterId` → `detailClusterId` 恒 null、`SubtopicDetailPanel` 不再渲染（组件与 useDetailPanel 暂留承载 activeClusterId 同步，待大纲改造清理）。 · **画布导航改版步骤 5 + 合并改版**（读/聚焦解耦 useBookScope〔openReader/toggleFocus/clearFocus/closeReader〕；顶栏「主题切换」与「书聚焦 chip」两下拉合并进单个 `TopicNavigator`〔上段本主题的书含阅读/靶心、下段切换其他主题；聚焦时旁挂「只看《X》✕」药丸〕；`BookSpineDock`/`CanvasScopePill`/`BookScopeMenu` 退役、书行抽 `BookScopeRow`；删画布左上「主题·研究」浮标；CanvasWorkspacePage 瘦身 436→292，抽 ReaderDrawer/AgentPanel）**合并 main**：对话 Agent 跨书检索二期（多书无 focus 默认跨书作答 + citation.bookId 跳对书）+ 研究范围情境一期（CanvasWorkspacePage 组装 researchScope → AgentPanel → ChatPanel → bookCtx.scope）+ 'card' 子簇恢复 BEV-295 胶囊下钻 + 详情面板统一卡片（isCardStack）+ BEV-297 全部集成 + 修空岛竞态 + 修簇撑出岛外/竖排重叠 + card 卡头改渲话题标题(cluster.title)、折叠隐藏摘要 + 卡头统一胶囊（方案A：钴蓝淡描边、CARD_NODE_W 340、标题 14px） · 活跃开发区（ConversationCanvas 热区）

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
| `ConclusionCardNode.tsx` | 结论卡（新式节点聚合，~1040 行，目录内最大文件）：8 种版式、递归子卡、编辑模式 ✎（BEV-294 PR6）；**子簇胶囊（capsule 分支）**：两行纵向堆叠（flex-col justify-center）——第一行「↳ 父簇名」10px 灰字归属行（仅 isChild && parentTitle，显示父子关系），第二行原有「主题 + 右向箭头」（交互/选中/样式不变），定高 66px 布局未动；**BEV-305**：胶囊加「+N」隐藏后代计数徽章（hiddenDescendants > 0） |
| `CanvasNode.tsx` / `ClusterGroupNode.tsx` | 要点节点 / 簇包围盒 |
| `TreeStationNode.tsx` | 树形干支脉络站点圆形节点（BEV-305）：一级 22px 实心圆、子级 20px、叶簇 10px 空心圆；点击切换 collapsed 态；白色 chevron down（collapsed 时旋转 -90°）；不可拖不可选 |
| `canvasSpineAssembly.ts` | 树形干支脉络纯逻辑层（BEV-305，<250 行）：buildStationNodes()（生成 treeStation 节点对象）/ buildSpineEdges()（生成 parent→child 树枝边 + 一级站点主干边）/ collectLineage()（沿 parentClusterId 收祖先链）/ applyLineageHighlightToEdge()（应用高亮样式）；零 Hook、零副作用，便于单测复用 |
| `IslandRegionNode.tsx` + `canvasIslands.ts` | 群岛分组软轮廓与装箱（BEV-271/272）；PR2：岛间横向优先（宽高比 2.4 推行宽）+ 岛内窄块 ≥4 分两列 |
| `HierarchyNodes.tsx` + `canvasTree.ts` + `SubtopicDetailPanel.tsx` | 多级簇树与详情页（BEV-259/295；进出进回归后为唯一阅读/编辑容器——onSaveNode/onSaveClusterTitle 传入即页内可编辑）；详情页改版：去顶栏、标题下沉、浮动药丸两颗、集成 DetailOutlineRail 三档停靠（**317 行，暂超 300 建议线**）；主题镜头外层整页滚（overflow-y-auto detail-panel-scroll 237 行 div）、正文列去 overflow、rail sticky 跟随、顶部 pt-14 统一两列组 239 行；tight 档间距 26px；**大纲收展状态由 SubtopicDetailPanel 统一持有**（`outlineCollapsedIds` state + `toggleOutlineCollapse` 回调），传给 DetailOutlineRail，档位切换/浮层与 rail 切换时共享，tocOpen 开合不再丢状态 |
| `DetailOutlineRail.tsx` | 话题详情页大纲 rail（新，109 行）：纯受控视图（currentId/tocOpen/overlayOpen props，currentId 变时自关浮层），三档响应式停靠——**full 档 288px / tight 档 204px** / none 转浮层 288px。full/tight 时 sticky rail 无 chrome 排灰底（width 过渡 280ms 缓动）内渲 `<OutlineSidebar variant="rail" />`，none 时 absolute in page 浮层（right-4 top-16，不 portal；仅点外关闭层 portal 到 body）+ 中央提示药丸；Esc 关浮层（capture+preventDefault）；**新增可选 props `collapsedIds`/`onToggleCollapse` 二层透传给两处 OutlineSidebar**（档位切换/浮层与 rail 切换时共享状态，防 tocOpen 切换导致状态丢失） |
| `hooks/useDetailDockState.ts` | ResizeObserver 自适应容器宽度（新，58 行）：DOCK_FULL=1028 / DOCK_TIGHT=770 阈值，输出三档 'full'|'tight'|'none' |
| `canvasNodeSections.tsx` | 积木元数据/工厂 + SectionEditor + SectionBlock + 详情页阅读件 CanvasNodeReadContent / 可编辑件 CanvasNodeEditContent + AddSection（画布卡与详情页共用） |
| `OutlineSidebar.tsx` + `canvasOutline.ts` | 大纲结论投影派生视图（BEV-268/295）；导航改版后由 `OutlineFloat`/`DetailOutlineRail` 复用；**variant='float'|'rail' 显示变体**（float 缺省 14px 缩进+徽章+单行截断、rail 12px 缩进+仅有子徽章(簇·N)+无子占位对齐+两行换行+字号 12px）以适配不同容器宽度；**受控 props `collapsedIds?`/`onToggleCollapse?`**（传入则用受控状态，缺省回退本地 state——保持 OutlineFloat 等旧调用方零改动） |
| `OutlineFloat.tsx` | 大纲画布右上浮层壳：开关按钮 + 限高滚动容器内渲 `OutlineSidebar`，受控 open/onToggle，与阅读并存；点外部（portal 关闭层）/Esc 均关。详情页打开时（detailClusterId != null）由上层条件不渲（大纲改由页内 DetailOutlineRail 承载）|
| `canvas.css` | 画布专属样式（Tailwind 覆盖不到的 RF 内部元素）：边 hover 转钴蓝（!important 盖内联、限 .selectable）；节点布局位移 300ms 过渡（.dragging 禁用、reduced-motion 降级，PR2）；详情页滚条样式（`.detail-panel-scroll::-webkit-scrollbar` 8px 宽、--canvas-rule 色、hover --canvas-sum）；颜色只取 `--canvas-*` token |
| `BookScopeRow.tsx` | 「本主题的书」单行（封面+进度+「阅读」「靶心」两独立按钮，分别调 openReader / toggleFocus，互不触发）；供 `TopicNavigator` 合并下拉复用 |
| `RelationPicker.tsx` / `CanvasInfoCard.tsx` | 已有边「改关系」选择器（拉线判不到关系时的回退弹窗已移除，BEV-297）/ 节点边浮层信息卡 |
| `canvasLayout.ts` / `canvasMergeView.ts` | 几何工具 / 软合并去重渲染（BEV-202） |

## 新建体系（BEV-337）

> 最后核实：2026-07-12 · 撤销栈集成(Z1) + 空岛按钮接线(T1) + 右键「新建节点」改造(T2) + 单测(T3)

右键画布空白菜单新增「新建簇」项，允许用户在右键坐标处立即创建空岛并进入命名态。整体设计秉承「零后悔」原则：

### 新建流程与撤销栈

- **新建簇**（handleCreateCluster 在 useCreateFlow）：右键「新建簇」→ screenToFlowPosition 转屏幕坐标 → 创建 CanvasIsland（title=null、titleLocked=false、位置/锚点自动） → svc.insertIsland 落库 + store.addIsland 同步 → **pendingRenameIslandId 进编辑态信号** → IslandRegionNode 看到 autoRename=true 自动焦点 + input 选中。

- **命名完成与撤销栈**（Z1）：IslandRegionNode.commit() 检查 val.trim() → 若有内容且变化 → onSaveTitle 回调（改岛名） → **若 autoRename && onPushUndoAfterRename，await 推撤销栈**。pushUndoAfterRenameCluster 闭包捕快照，undo 调 deleteIsland（硬删）+ loadScope 重载，redo 重建岛（同 id）+ renameIslandByUser 改名 → store.pushUndo 入栈。

- **未命名自愈**：命名框 Esc/onBlur 时 val.trim()=空 → 若 data.title=null（从未有名字）→ onDeleteIsland 直接删除（**不入撤销栈、无 toast**，零后悔理念）；若曾有名字（title 非空）→ 重置输入框、保留岛（不允许清空已命名岛）。

- **空岛按钮**（Z2）：clusterCount=0 时在岛体中央渲「＋ 新建节点（或拖卡片进来）」虚线按钮（disable 态，点击穿线待接）。视觉与「整理」按钮同规范（淡描边、hover 亮背景）。

### K1 缺陷修复

`deleteEmptyIslands` SQL 条件改为 `title_locked = 0 AND id NOT IN (...)`——用户已手动命名的岛（title_locked=1）即使成员为空也是合法保留（自用尚未挂卡的簇容器）。未命名的临时岛本就走零后悔删除，不会活到自愈回收逻辑。`deleteCluster` 内联的空岛回收（删卡后岛若空即删岛）**不改**——删除动作后的回收不分 titleLocked，原子删。

### 工程架构

**T1：空岛按钮接线**（IslandRegionNode → handleCreateClusterInIsland）

- useCreateFlow 新增 `handleCreateClusterInIsland(islandId)` 函数：接收岛 id → 在该岛内创建单簇（title=null、archetype=null）→ 不产生节点 → 进编辑态（setPendingRenameIslandId）
- CanvasInner 提取 handleCreateClusterInIsland 并穿线给 useCanvasNodes
- useCanvasNodes：新参数 `handleCreateClusterInIsland?` 穿线给 IslandRegionData.onCreateClusterInIsland
- IslandRegionNode：
  - IslandRegionData 接口新增 `onCreateClusterInIsland?` 可选回调
  - clusterCount===0 && !editing 时渲「＋ 新建节点（或拖卡片进来）」按钮（虚线淡描边）
  - 按钮 onClick → `data.onCreateClusterInIsland?.(data.islandId)` → 在该岛创建簇并进编辑态

**T2：右键「新建节点」改造**（handleCreateFromMenu → handleCreateNode）

旧行为（createNodeAt）：产生游离节点，无岛无簇，命名不落撤销栈。
新行为（handleCreateNode，取代 handleCreateFromMenu）：
- 创建位置 = 右键点的画布坐标（screenToFlowPosition）✓
- 产物 = 岛 + 单 cluster（archetype='card'）+ 节点 ✓
- 立即进编辑态（autoRename=true）✓
- 命名成功后推撤销栈（pushUndoAfterRenameNode）✓

实现：CanvasInner 的 useCreateFlow 提取 handleCreateNode 改为有效名，CanvasOverlays 右键菜单的「新建节点」项改为调 handleCreateNode（取代旧的 handleCreateFromMenu）。

IslandRegionNode commit 流程改动：根据 clusterCount 区分撤销函数——
- clusterCount > 0（新建节点）：调 onPushUndoAfterRenameNode（undo=删簇级联删岛，redo=重建岛+簇+节点+改名）
- clusterCount === 0（新建簇）：调 onPushUndoAfterRename（undo=删岛，redo=重建岛+改名）

**T3：单测**（canvasStore.emptyIsland.test.ts）

T3.1：deleteEmptyIslands SQL 豁免验证
- SQL 条件 `title_locked = 0` 确保 title_locked=1 的空岛保留（用户手动命名的容器）
- 单测验证逻辑：空岛被清 ⟺ title_locked=0 且无簇成员

T3.2：新建撤销序列
- 新建簇命名 → undo 删岛 → redo 重建岛+改名
- 新建节点命名 → undo 删簇（级联删岛）→ redo 重建岛+簇+节点+改名
- 单测验证：内存状态一致性（addIsland/deleteIsland/removeCluster 的还原）

### 工程架构

CanvasInner：
- useCreateFlow hook（新，275 行）返回 `handleCreateCluster`/`handleCreateNode`/`handleCreateClusterInIsland`/`pushUndoAfterRenameCluster`/`pushUndoAfterRenameNode`
- pendingRenameIslandId state（来自 useCreateFlow）通过 useCanvasNodes 传给 IslandRegionNode 作 autoRename 信号

useCanvasNodes：
- 新参数 `pushUndoAfterRenameCluster?` 穿线给 IslandRegionData.onPushUndoAfterRename
- 新参数 `pushUndoAfterRenameNode?` 穿线给 IslandRegionData.onPushUndoAfterRenameNode（含岛 id、簇 id 自动查询）
- 新参数 `handleCreateClusterInIsland?` 穿线给 IslandRegionData.onCreateClusterInIsland
- IslandRegionNode data 对象新增上述回调属性

IslandRegionNode：
- IslandRegionData 接口新增三个可选属性：`onPushUndoAfterRenameNode?`、`onCreateClusterInIsland?`
- commit() 变异 async，命名成功后根据 clusterCount 选择调用不同撤销函数
- 新增「＋ 新建节点」按钮 JSX（clusterCount===0 时，虚线样式，关联 onCreateClusterInIsland）
- onBlur/onKeyDown 调用改为异步 `.catch()` 接错
- **IslandRegionNode 编辑流**：`data.autoRename` 真时进编辑态；commit 时判 `val.trim()` ——有内容则保存+推撤销，无内容且从未命名则删岛，否则保留原名（已命名岛不允许清空）。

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
| `useMarqueeSelect`·`marqueeLogic.ts`·`useMarqueeMouseHandler.ts` | **BEV-338 最终审定（W1-W5）**：①**旧框选系统删除（W1）**：selectedFreeIds/boxSelectionRef/handleSelectionChange/handleSelectionEnd 全删（旧 RF 原生框选已被 useMarqueeSelect 完全替代）；useCanvasKeyboard Enter 快捷键删除（改由菜单操作）；CanvasOverlays selectedFreeCount→selectedItems；快捷键小抄删 Enter 行。②**坐标系统一（W2）**：useMarqueeMouseHandler handleMouseDown/Move/Up 全部坐标改为 wrapper 相对系（由 useMarqueeMouseHandler 在全局事件中计算 clientX/Y - wrapperRect.left/top）；computeSelection 无需额外转换。③**模式生命周期补漏（W3）**：menuPos 被清除时自动 exitMarqueeMode()（useEffect 监听 menuPos 变化）；框选模式下禁用 onNodeClick（marqueeMode ? undefined : handleNodeClick）；nodesDraggable/panOnDrag 已受控。④**撤销闭包修正（W4）**：performFormCluster 快照包含 islandId/parentClusterId/sortKey 全量（返 {entry, newIslandId}）；performBatchDelete 快照复用无过期风险；单测补 undo→redo parent/sort 恢复验证。⑤**行数整改（W5）**：useMarqueeSelect 435→225 行；拆出 `marqueeLogic.ts`（纯函数几何判定·rectsIntersect/rectContains + performFormCluster/performBatchDelete，242 行）+ `useMarqueeMouseHandler.ts`（鼠标事件处理 + 全局监听 cleanup，85 行）；CanvasInner 净减 88 行（删鼠标处理/旧成簇逻辑/selectedFreeIds 清理）。单测新增 marqueeLogic.test.ts（相交/包含判定 + 缩放场景）。 |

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

## 撤销栈（BEV-333 统一基础设施）

**架构**：纯逻辑管理器 `CanvasUndoManager`（`src/services/canvasUndo.ts`，纯函数+轻量class无React，busy 标志防并发）+ Zustand store 薄封装（记录 lastScopeKey）+ 键盘快捷键/业务操作集成。
- **双栈分离**：`userStack`（公开API/UI用）/ `autoStack`（Agent 操作预留）/ `redoStack`；按来源分栈，本期仅 user 栈实装。
- **不阻断命令**：每次操作 `undo()`/`redo()` 调用方异步闭包 = undo/redo 逆操作（回写 DB + 更新 store）。执行失败条目丢弃并返回错误（悬空引用安全），成功推对栈。
- **容量约束**：上限 100 条，超出从底部 FIFO 弹出（防内存爆炸）；新操作自动清空 redo 栈。
- **镜头隔离**（BEV-333 / F1）：`loadScope` 仅当 scopeKey 变化时才清栈（避免同镜头内部刷新如落卡/删簇时误清）；`reset()` 仍无条件清。
- **首期接入**：改名操作（`updateClusterTitle` / `updateIslandTitle`）捕获旧值，成功后 `pushUndo(entry)`；undo/redo 闭包延迟取 store 再执行操作。后续删除/拖动/新建/框选等各体系逐期接入一律用 `createUndoEntry()` 工厂（BEV-333 / F2）。

**快捷键**：
- `Cmd+Z`（或 `Ctrl+Z` 兼容）→ `undoLast()`；失败静默（无可撤销），成功 toast 操作标签。
- `Shift+Cmd+Z`（或 `Shift+Ctrl+Z`）→ `redoLast()`；同样失败静默。
- 输入/编辑态（input/textarea/contentEditable）不拦截，让浏览器原生撤销工作。
- 仅画布页面生效（挂在 `useCanvasKeyboard` 内）。

**代码位置**：
- 栈管理：`src/services/canvasUndo.ts`（CanvasUndoManager 类 + `createUndoEntry()` 工厂 F2）+ 单测 `canvasUndo.test.ts`（含 F5 busy 测试）
- Store 集成：`src/stores/canvasStore.ts` → `lastScopeKey` state + `pushUndo/undoLast/redoLast/clearUndo/canUndo/canRedo` actions（F1 镜头隔离逻辑）
- 改名接入：`src/components/ConversationCanvas/hooks/useCardEditing.ts`（簇改名，F2 工厂/F3 闭包优化）+ `useIslandLayout.ts`（岛改名，F2/F3/F4 null 语义/F7 toast）
- 键盘绑定：`src/components/ConversationCanvas/hooks/useCanvasKeyboard.ts`（快捷键判定）+ `hooks/useUndoShortcuts.ts`（F6 拆分回调 + toast 逻辑）

## 关键数据流

- **对话 → 落卡**：卡片对象在调用方（`useCanvasExtract`）经 `cardExtractService`（`extractCard`/`extractCards`，DeepSeek 提炼统一卡片 {conclusion, summary, blocks}，BEV-297）先提炼好，再由 `ChatPanel/landing.ts landCard()` 直接 `canvasStore.addCluster`（原子写 cluster+单节点）落库并聚焦新卡；`landCard()` 本身不调 extract。删旧簇经 `snapshotAndRemoveStale()`（landGraph/landCard 共用）：**单次** getState 读取，同一份 stale 清单既构撤销快照也做删除（消除两次读取间集合变化 → 撤销恢复错误集合的窗口）；快照取第一个旧簇、删除清全部同源旧簇，单簇删除失败不中断流程（无跨调用事务）。**自动分岛只发生在多卡批量总结流程**（`useCanvasExtract` 里 `landCards()` + 逐一 `placeCandidateCluster()` 之后调 `regroupIslands()`），单卡 `landCard()` 不触发分岛。
  - ChatPanel 已由单文件拆为目录（对齐 ReaderPage）：外壳 `ChatPanel.tsx` + 容器 `useChatPanel.ts` + 域 hook `hooks/useChatStream|useChatScroll|useCanvasExtract` + 纯逻辑模块 `landing.ts`（landGraph/landCard/landCards 内部并发容错）、`placement.ts`（placeCandidateCluster 落位四态，注入 patchUndo 回调；判定后用最新 store 复核候选在场——「撤销此次」抢先删簇时放弃落位，BEV-298）。改落卡/落位/总结逻辑进 `useCanvasExtract` + 这两个模块。**Agent 面板重设计（2026-07-07）**：①回合骨架——用户消息改钴蓝淡底气泡（`canvas-accent-tint`、rounded-2xl、≤85% 宽，替代原「右侧细竖线」方案1；AI 保持全宽静默文档流），用户引文 chip 移到气泡外、点击展开全文；②容器分层——`AgentPanel` 恢复左发丝线、`WorkspaceTopBar` 加底部发丝线、面板标题改「研究助手」（与顶栏开关统一）+ 底部发丝线，面板三段左右内边距统一 16px；③动作显性化——回答动作条常显左对齐（「提炼到画布」淡底主按钮 + 复制 + 重新回答〔仅最后一条 assistant、未提炼时；就地清空复用同一消息 id 重跑，落库靠 `saveMessage` 按 id upsert〕），生成指示器 `GeneratingIndicator`（极光胶囊+「停止」）isLoading 全程可见——**软停止**在 `useChatStream`（llm 链路无 AbortSignal，UI 层截停：半截非空落库、为空移除占位，迟到的 onDone/onError 按截停标记丢弃），总结边界分隔线「上次已提炼到画布」（`useChatPanel.summaryBoundaryId`，与 `runSummarize('since_last')` 同源 `loadSummarizedMessageIds`）；④规范收敛——ChatInput 三处 `#3a7afe`→`--brand`、AuroraPill 改 §1.6 极光四色/12px/4s、确认弹窗 `#e5484d`→`--danger` 描边幽灵按钮、引用角标 20px 命中区、来源改书目 chips 常显（`CitationList`）；⑤情境文案——`chatUtils.chatPlaceholder/buildSuggestedPrompts` 随 `researchScope` 切口径，空状态抽 `ChatEmptyState`（主题引导+建议问题 chips 点击即发）；**无 scope（ReaderPage 单书）全部走旧文案旧行为，零回归**。
  - **对话 Agent 研究范围情境 + 跨书检索**：`CanvasWorkspacePage` 组装 `researchScope`（主题名 + 成员书单 + `focusBookId`=正打开在读的书）→ `ChatPanel` prop → `useChatPanel` 塞进 `bookCtx.scope` → `aiChatService`。多书主题下 Agent 据此路由：有 focus 锚定在读那本、无 focus【默认跨全主题检索、综合作答、逐条标出处书】、模型传 `book` 参数则收窄到某一本（二期，详见 [services-ai.md](services-ai.md) 对话 Agent 行）。跨书回答的引用带出处书 `citation.bookId`，`handleCitationJump` 据此打开【正确】那本书再经 `pendingCitationJump` 跳转高亮。
- **画布 → 对话/原文**：全部经 canvasStore 的 pending 信号（`pendingFollowup` 追问、`pendingCitationJump` 看原文跳 CFI、`pendingScrollMessageId` 滚到消息等），生产者 set、消费者 consume。
- **删除**：簇软删（is_deleted）+ 级联；节点/边硬删。**空岛回收**：删簇（`deleteCluster`）后该簇原属岛若再无存活成员即连岛一并硬删；`removeCluster` 内存同步移除；存量孤儿空岛由 `deleteEmptyIslands` 在 `loadScope` 加载时自愈（详见 [data-model.md](data-model.md) 空岛回收）。

## 三式删除系统（BEV-335）

**背景**：`deleteCluster` 是 `DELETE FROM` 硬删，数据删后无法重载恢复。Cmd+Z 撤销必须从数据库重建，需完整快照（cluster 行+全部节点+相关边+子级原属性）。三式删除各有所需的 undo 数据与交互反馈。

**三式行为**（`src/services/canvasDeleteService.ts`）：

1. **删节点·孤儿沉底**（`deleteNodeOrphanSink`）
   - 行为：删该簇（及其节点/边），子级簇母指针改 NULL、sort_key 排到岛顶层底部（保留相对顺序）
   - 快照：被删 cluster 行 + 其全部节点 + 全部相关边 + 直接子级的原 parentClusterId/sortKey（用于 undo）
   - Undo 恢复：`undoDeleteNodeOrphanSink` → `insertCluster` 重建原簇 → `updateClusterParent` 复原子级母指针 + `updateClusterSortKey` 复原 sort_key
   - UX 入口：焦点簇卡头 ✕ 按钮（`useNodeOrphanSink` hook；脉冲高亮孤儿 100ms 错时阵列）
   - 代码位置：`src/components/ConversationCanvas/hooks/useNodeOrphanSink.ts`（78 行）

2. **解散岛**（`disbandIsland`）
   - **新语义（2026-07-12 产品验收拍板）**：全层级拍平——岛内**每一个 cluster（所有深度）**各自独立成单卡新岛，parent_cluster_id 全部置 null，父子关系彻底解除（覆盖此前仅拆顶层）
   - 行为：遍历对象从 topClusters → collectAllClustersRecursive 全部 cluster；每个 cluster 建新岛并 assignClusterToIsland + updateClusterParent(id, null)；原岛删除
   - 快照扩充：clusterIslandIdBackup 从 `{id, islandId}` 改为 `{id, islandId, parentClusterId, sortKey}`（撤销需完整复原层级与排序）
   - 退化保护（G1）：岛内 cluster 总数 ≤1 时，解散无意义 → toast 提示「该簇只有一个节点，无可解散」、return 不执行操作、不入撤销栈
   - 按钮禁用（G2）：`IslandRegionData.canDisband = (allClusterCount > 1)`，解散按钮在单节点岛上置灰禁用、title 同步改文案
   - 新岛落位（T1 修复）：既有岛作 fixed 障碍、新岛 fixed=false 初锚原岛位置，调 `packIslands` 避免叠到既有岛 → `updateIslandPosition` 写回坐标。尺寸估算复用 buildIslandLayout 口径（内容 300×240 + padding + header）；runRef 跟踪新岛 id（redo 更新）→ undo 显式删新岛（T2 改造）；新岛数=全部簇数（拍平后不再是树结构）
   - Undo 恢复（T2 改造）：`undoDisbandIsland(snapshot, backup, newIslandIds)` → `insertIsland` 恢复原岛 → 逐项 `assignClusterToIsland` + `updateClusterParent` 复原 islandId/parentClusterId + `updateClusterSortKey` 复原排序 + `deleteIsland` 删 newIslandIds 新岛（避免幽灵岛）
   - UX 入口：①岛头「±」解散按钮（`IslandRegionNode` button；`useDisbandIsland`）；②右键岛菜单「解散簇」（T3）
   - 代码位置：`src/services/canvasDeleteService.ts`（98-145 行）+ `src/services/canvasDeleteUndo.ts`（54-83 行）+ `useDisbandIsland.ts`（1-149 行）+ `IslandRegionNode.tsx`（28-30 行、115-127 行）+ `useIslandLayout.ts`（137-142 行）

3. **硬删岛**（`hardDeleteIsland`）
   - 行为：彻底删岛及全部内容（簇+节点+边），无软删余地
   - 快照：岛行 + 岛内全部 cluster 行（及各簇的节点/边快照）
   - 删除顺序（F4 S2 收尾）：子先父后（`allClusters.reverse()`），缩小悬空父指针窗口；任何 deleteCluster 失败直接抛给 hook（无 try/catch），toast 报错、撤销条目不入栈
   - 异常处理注意：多步删除无数据库事务保护，中途失败可能部分完成。undo 恢复也无原子性保证，中断后进度丢失（产品需求暂无完整回滚方案）
   - Undo 恢复：`undoHardDeleteIsland` → `insertIsland` → 逐簇 `insertCluster` 重建（包括所有子级和边，父先于子）
   - UX 入口：①二次确认弹窗（`useHardDeleteIsland` hook）；②右键岛菜单红色「删除簇及全部节点」（T3，触发 setPendingHardDeleteIslandId）
   - 代码位置：`src/components/ConversationCanvas/hooks/useHardDeleteIsland.ts`（81 行）

**快照设计**（`ClusterSnapshot` 接口）：
- `cluster: CanvasCluster` —— 簇行全量
- `nodes: CanvasNode[]` —— 该簇全部成员节点
- `edges: CanvasEdge[]` —— 端点涉及该簇的全部边（含跨簇边）
- `orphanMetadata: Array<{id, parentClusterId, sortKey}>` —— 直接子级的原属性（仅删节点时填）
- `island?: CanvasIsland` —— F3 单簇岛撤销：删节点时捕获所属岛，undo 时若岛已消失则复活

**Undo 闭包约定**：每个操作创建 UndoEntry（`createUndoEntry(label, undoFn, redoFn)`），其中 undoFn 是闭包捕获删前快照 → 调 Db 恢复函数 → 最后 `loadScope` 刷新 store；redoFn 重放删除。闭包内部可 `useCanvasStore.getState()` 延迟读最新 store（应对「撤销此次删除后又撤销上一步改名」的多操作场景）。

## 簇拖动体系（BEV-336）

**背景**：岛内簇可沿树层级移动（改 parent）或改排序（改 sort_key），跨岛迁移整棵子树（批改 island_id）。定稿五条交互（落点三区+禁区+幽灵拖动）。

**状态层**（`hooks/useDragState.ts`，纯逻辑）：
- `draggedClusterId`：被拖簇 id，记录拖动起点
- `targetClusterId + position`：落点簇及其区域（become-child/insert-before/insert-after/promote-to-top）
- 防循环检测：`isDescendant()` 判定目标是否为拖动簇后代（禁区）
- 三区判定：`determineDropPosition(relativeY)` 按鼠标相对卡片位置（0-28% 上边界/28-72% 中段/72-100% 下边界）判落点

**视觉层**（`hooks/useDragInsert.ts` + `DragInsertLineOverlay.tsx` + `DragGhostBadge.tsx`）：
- 插入线：蓝色 1px 虚线（仅 insert-before/after 时显示，屏幕坐标固定）
- 卡面高亮：中段落点时背景加淡钴蓝底（opacity 0.08）
- 幽灵徽章：fixed 定位跟鼠标，渲「卡标题 + 后果文案」（成为子级/排到此处/提为顶层/加入该簇）
- 原卡变淡：拖动态时 opacity 0.4（视觉反馈卡已离场）

**数据层**（`canvasService.ts` 扩展函数）：
- `calculateSortKeyForInsertion(parentId, position, targetId, allClusters)`：中点插值算法，间隙过密（<1e-6）时触发同父 rekey（等差步长 256）
- `updateClusterParentAndSortKey(clusterId, newParentId, newSortKey)`：原子改 parent + sort_key
- `moveClusterToNewParent(draggedId, newParentId, newSortKey, newIslandId, descendants)`：完整拖动落库（改 parent/sort_key，批改 island_id 含子树）

**单测**（`__tests__/bev-336-drag.test.ts`，15 项）：
- sort_key 中点插值（4 题）+ rekey 临界（1 题）
- 防循环判定（6 题）：含直接子级、孙级、平级、反向、自循环边界
- 三区命中计算（4 题）：边界值精确性

**编排层接线**（BEV-336 B-2 review 修复五项）：
- `useCanvasDrag` hook（~310 行）：RF 三事件挂载 + 8px 阈值防误触 + elementFromPoint + 岛 ID 检测 + DOM 祖先遍历 + 四种落点执行 + 跨岛 promotion + 实时 ref 同步 + 撤销栈集成 + null sortKey 精确还原
  - **X1**：任何层级都可拖（深层→顶层并排）；draggable: true；8px 护栏防误触点击/双击
  - **X2**：底板空白落点捕获目标岛 ID（跨岛提顶层）；calculateSortKeyForInsertion targetIdx=-1 支持末尾
  - **X3**：ref 实时同步落点（targetClusterId/targetIslandId/position），避免 React state 滞后
  - **X4**：become-child sortKey 计算验证通过（targetIdx=-1→末尾）；单测已补（X2/X4）
  - **X5**：null sortKey 允许在参数类型中；精确恢复（moveClusterToNewParent 参数调整）
- `canvasDragLogic` 模块（~90 行）：纯逻辑函数集（后代收集、命中检测、岛 ID 检测、坐标计算）
- `CanvasInner` 接线（净增 ~10 行）：`handleNodeDragStart/onNodeDrag/onNodeDragStop` 三事件挂 RF + 包装回调链式调用两个系统
- `CanvasOverlays` 接线（净增 ~7 行）：渲 `<DragInsertLineOverlay>` + `<DragGhostBadge>`

**幽灵冻结方案**（原卡保位变淡）：
- DragStart 记初始位置 + 快照
- onNodeDrag 每帧将节点 position 写回原位（本体不动），本体加 opacity 0.4
- DragGhostBadge fixed 跟手，渲 RF 无法触及的「标题 + 后果预告」
- DragStop 后执行或无效静默复原

**撤销栈接入**：
- 拖前捕获 {draggedId, 旧 parentId, 旧 sortKey, 旧 islandId, 后代 id 列表}
- 落库后用 `createUndoEntry` 推栈（undo 反向写回、redo 重放新值）
- 子树 island_id 跟随批量迁移（`moveClusterToNewParent` 已支持）

**已知边界**（并发容错、空簇自愈）：
- **边界 1**：拖动期间 Agent 改树/用户撤销可导致前子树被改，descendants 列表以拖动时点为准（鼠标落地时已捕获，本操作独立不受后续 store 变更影响）；多并发改动不做顺序保证，归入 S6 并发容错计划
- **边界 2**：把最后一个节点（唯一子级）拖离其父簇后，父簇变空；loadScope 加载画布状态时会自动调用 `deleteEmptyIslands(scope)` 回收 0 簇空岛（见「空岛回收」条目的「自愈」机制），无需 DragStop 显式调用

**代码位置**：
- 编排：`src/components/ConversationCanvas/hooks/useCanvasDrag.ts`（299 行）、`canvasDragLogic.ts`（68 行）
- 基础：`src/components/ConversationCanvas/hooks/useDragState.ts`（105 行）、`useDragInsert.ts`（97 行）
- 视觉：`src/components/ConversationCanvas/DragInsertLineOverlay.tsx`（30 行）、`DragGhostBadge.tsx`（60 行）
- 数据：`src/services/canvasService.ts`（+95 行）新增 3 个导出函数
- 单测：`src/components/ConversationCanvas/__tests__/bev-336-drag.test.ts`（143 行）

**已完成**：
- ✅ 数据层（sort_key 插值 + 防循环 + 三区判定）+ 纯逻辑单测
- ✅ 视觉层组件框架（插入线、幽灵徽章、原卡淡化 CSS）
- ✅ **UI 编排接线**（RF 三事件 + 命中检测 + 撤销栈）—— B-2 完成

## 约束

- 编辑模式规则（BEV-294 PR6）：卡头 ✎ 切换；就地改文字；＋同级插板块 / ＋子级选版式生成子卡（灰占位直接填写，延迟落库，未填即撤）。
- 岛名 `title_locked`：用户手改后自动分组不再覆盖。
- 数据演进只用 ADD COLUMN，兼容旧 detail_json。
