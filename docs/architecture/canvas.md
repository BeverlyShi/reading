# 研究画布（ConversationCanvas）

> 最后核实：2026-07-03 · 依据：全量代码核查（Haiku 探索代理）· 活跃开发区（BEV-294 分支）

## 在哪里

入口 `src/pages/CanvasWorkspacePage.tsx`（左阅读面板 + 中画布 + 右 ChatPanel）。画布本体 `src/components/ConversationCanvas/`（基于 @xyflow/react）：

| 文件 | 职责 |
|---|---|
| `index.tsx` | 画布主组件（~1700 行）：布局、拖放、连线、删除、聚焦 |
| `ConclusionCardNode.tsx` | 结论卡（新式节点聚合）：8 种版式、递归子卡、编辑模式 ✎（BEV-294 PR6） |
| `CanvasNode.tsx` / `ClusterGroupNode.tsx` | 要点节点 / 簇包围盒 |
| `IslandRegionNode.tsx` + `canvasIslands.ts` | 群岛分组软轮廓与装箱（BEV-271/272） |
| `HierarchyNodes.tsx` + `canvasTree.ts` + `SubtopicDetailPanel.tsx` | 多级簇树与子话题详情（BEV-259/295） |
| `OutlineSidebar.tsx` + `canvasOutline.ts` | 左栏大纲投影（BEV-268/295） |
| `RelationPicker.tsx` / `CanvasInfoCard.tsx` | 手动连线关系选择 / 节点边浮层信息卡 |
| `canvasLayout.ts` / `canvasMergeView.ts` | 几何工具 / 软合并去重渲染（BEV-202） |

## 数据模型

层级：**岛 island → 簇 cluster（=一张结论卡，可多级）→ 节点 node（卡内要点行）→ detail_json（sections + 递归 subCard，最多 3 层）**。类型定义集中在 `src/services/canvasService.ts`（CanvasCluster / CanvasNode / CanvasEdge / CanvasIsland / NodeDetail / NodeSubCard / CanvasArchetype / NodeOrigin）。表见 [data-model.md](data-model.md)。

- 锚点多态：`book_id XOR project_id` 恰一个非空（单书画布 vs 项目全景）。
- 版式 archetype 8 种；AI 只生成 5 种（points/chain/contrast/unit/metric），problem_solution/hierarchy 为遗留只读。
- 来源记账 `NodeOrigin: 'ai' | 'user' | 'user-edited'`。

## 关键数据流

- **对话 → 落卡**：`ChatPanel/landing.ts landCard()` → `cardExtractService.extractBlockToCanvas`（DeepSeek 提炼树形卡）→ `canvasStore.addCluster`（原子写 cluster+nodes+edges）→ `islandGroupingService` 自动分岛 → 聚焦新卡。
  - ChatPanel 已由单文件拆为目录（对齐 ReaderPage）：外壳 `ChatPanel.tsx` + 容器 `useChatPanel.ts` + 域 hook `hooks/useChatStream|useChatScroll|useCanvasExtract` + 纯逻辑模块 `landing.ts`（landGraph/landCard/landCards）、`placement.ts`（placeCandidateCluster 落位四态，注入 patchUndo 回调）。改落卡/落位/总结逻辑进 `useCanvasExtract` + 这两个模块。
- **画布 → 对话/原文**：全部经 canvasStore 的 pending 信号（`pendingFollowup` 追问、`pendingCitationJump` 看原文跳 CFI、`pendingScrollMessageId` 滚到消息等），生产者 set、消费者 consume。
- **删除**：簇软删（is_deleted）+ 级联；节点/边硬删。

## 约束

- 编辑模式规则（BEV-294 PR6）：卡头 ✎ 切换；就地改文字；＋同级插板块 / ＋子级选版式生成子卡（灰占位直接填写，延迟落库，未填即撤）。
- 岛名 `title_locked`：用户手改后自动分组不再覆盖。
- 数据演进只用 ADD COLUMN，兼容旧 detail_json。
