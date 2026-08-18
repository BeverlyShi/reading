# 大纲 2.0 开发计划

日期：2026-08-15
依据：`docs/agent-v2-大纲2.0-简版PRD-20260815.md`（v0.7）+ 三轮代码盘点（方案评审、旧链路删除清单、MVP 差距盘点）
状态：**阶段 0–4 全部完成，阶段 5 完成文章生成**（2026-08-15，分支 `outline20-stage0-cleanup`，37 个 commit 未推送）

> 进度速记：全部改动在一个分支上，tsc / vitest 2466 例 / cargo 49 例全绿（worktree 无 .env ≈ CI）。
> **唯一未做：物理删除旧链路**——前置条件是新链路人肉验收通过（本节原文口径），删除清单见第四节，
> 随时可执行。旧链路当前零引用、留仓库作回滚保险（回滚办法见 `useChatPanel.ts` 头注释），有
> `legacyExtractUnreferenced.test.ts` 守卫钉着「文件在 + 零引用」两头。架构文档五份的同步更新与
> 物理删除同批做。

---

## 一、前置决策（已全部锁定）

1. **观点陈述落在簇标题**（PRD 决策 13）：新观点的完整判断句直接写入 `cluster.title` 并上卡，不再区分「话题标题」与「隐藏结论句」两层。实现口径：
   - 新建观点仍落「1 簇 + 1 节点」的物理形态以复用现有渲染；`node.label` 镜像写同一句陈述，详情面板不再承载第二句语义。
   - 存量旧卡**不做数据迁移**：原样显示旧标题，旧结论句仍在详情可见；用户编辑或 Agent 经确认的改写会使其自然升级为陈述句。
   - 旧提炼 prompt 的「标题 ≤15 字名词短语」约束随旧链路废弃。
2. **话题切换建议条随旧链路删除**，接受净损失（PRD 决策 12）。
3. **观点/问题的结构落点是簇**：`node_kind` 加在 `canvas_clusters` 上（簇已有多级树、可挂子、可挂材料，与 PRD 的大纲节点语义对应）。
4. **待整理区用哨兵岛**方案：每个研究主题一个 `kind='inbox'` 的特殊岛，复用全套簇/岛读写与拖动。
5. **大纲顺序翻转进主计划**（阶段 2），不作为可推迟专项：`read_outline` 骨架顺序、文章生成结构、大纲拖排序三者都悬在它上面。

## 二、总体节奏

六个阶段，每个阶段 = 一个或多个 worktree 分支，走 `/ship` 流程（PR + CI 绿才合入）。阶段内任务可并行的已标注。旧链路在阶段 4 末才断开引用、阶段 5 才物理删除——**全程保留一行可回滚的保险**。

```text
阶段 0  清场与资产抢救（可立即开工，天级）
   │
阶段 1  数据模型迁移 v74–v78（天级）
   │
阶段 2  顺序事实源翻转 ∥ ChangeSet 执行器 + Rust 事务命令（周级，两线并行）
   │
阶段 3  Agent 工具链与护栏 ∥ 大纲侧栏（周级，两线并行）
   │
阶段 4  变更反馈 UI + 入口切换（周级）
   │
阶段 5  物理删除旧链路 + 文章草稿生成（周级）
```

---

## 三、阶段任务

### 阶段 0 · 清场与资产抢救（不依赖任何新设计，立即可做）

目标：删掉已死代码；把要保留的资产从待删文件里**纯搬家**，行为零改动。这是后续删除的安全网。

| # | 任务 | 要点 |
|---|---|---|
| 0.1 | 删除已死代码 | `aiChatService.onSummarize` 回调 + `useChatStream`/`useChatPanel` 的 `runSummarizeRef` 链路（已核实无消费方）；`cardExtractService.extractCard`（无调用方）；`extractFlow.FRAMEWORK_KIND_ENABLED` 恒真开关内联 |
| 0.2 | 簇文本层搬家 | `canvasClusterDedupService` 的 `reprOf/reprText/tokenize/overlap/ClusterRepr/recallClusterCandidates` → 新建 `src/services/canvas/repr.ts`；`islandGroupingService`、`canvasOutline.ts`、`prompts/island.ts` 改 import；`canvasDedupService.normalizeLabel` 随迁 |
| 0.3 | 融合重写能力搬家 | `mergeCards` + `MERGE_SYSTEM_PROMPT` + `mergeClusterInto` + `isProtectedNode` → 新建 `src/services/canvas/materialMerge.ts`；模型任务名 `cardExtract` 改 `materialMerge` 单立档位 |
| 0.4 | 撤销算法搬家 | `ClusterSnapshot` + `placement.snapshot()` + 两个 `handleUndo` 的回滚算法 → 独立模块，作为 ChangeSet 撤销的种子 |
| 0.5 | 测试跟随迁移 | repr/tokenize/overlap 用例、mergeCards 用例挑出跟走；其余不动 |

验收门禁：`pnpm tsc --noEmit` + `pnpm test` 全绿；旧提炼链路人肉验收行为零变化（提炼、总结、撤销、整理按钮、大纲侧栏全部照常）。

### 阶段 1 · 数据模型迁移（v74–v78）

目标：八个核心对象的表结构就位。全部 append-only，接在 `src/services/db/schema/v70_plus.ts` 之后；加列迁移不混 UPDATE 回填（v70 重放幂等纪律），回填走代码侧 ensure 函数。

| 迁移 | 内容 |
|---|---|
| v74 | `canvas_clusters.node_kind TEXT NOT NULL DEFAULT 'claim'`（claim / question） |
| v75 | `CREATE TABLE canvas_materials`（id, cluster_id, content, role〔证据/例子/定义/机制/步骤〕, source_message_id, origin, order_index, created_at）+ cluster_id 索引。材料从 `detail_json.sections` 独立成一等对象 |
| v76 | `canvas_islands.order_index REAL` + `canvas_islands.kind TEXT NOT NULL DEFAULT 'chapter'`（chapter / inbox） |
| v77 | ChangeSet 两表：`canvas_change_sets`（id=planId 指纹, task_id, topic_id, status〔pending/applied/awaiting_confirm/rolled_back〕, based_on_version, source_message_ids, summary_json, created_at）+ `canvas_change_ops`（change_set_id, seq, op_type, target_id, payload_json, risk, reason, status, applied_result_json）。待确认方案复用 status，不另建表 |
| v78 | `projects.outline_version INTEGER NOT NULL DEFAULT 0`（乐观并发版本号） |

同步事项：语义关系枚举扩「冲突/引用」（仅 TS 层 `RelationshipType`/`REL_TYPES`/`REL_LABEL_CN`，零迁移）；`cluster_merged_sources` 范围记账**继续读写**，新链路写入后同样 `recordMergedSourceMessage`。

验收门禁：迁移在存量库上重放通过；现有全部测试绿。

### 阶段 2 · 两线并行

**2a 大纲顺序事实源翻转**（隐藏关键路径）

- 章节顺序：`islandOrder` 停读岛坐标，改读 `canvas_islands.order_index`；存量岛首次读取时按现坐标序补写 order_index（代码侧 ensure，不进迁移）。
- 节点顺序：`canvas_clusters.sort_key`（v41 已有，仅部分路径写）提升为唯一排序事实源，缺失时按 createdAt 补写。
- 对齐 `packIslands` / `regroupIslands` / 空岛回收：拖岛只改布局不再改章节顺序。
- 验收：拖动岛位置，大纲章节顺序不变；大纲侧栏顺序与 `read_outline`（阶段 3）将读到的一致。

**2b ChangeSet 执行器 + Rust 事务命令**（本需求唯一的 Rust 工作量）

- `CanvasChangePlan` 协议定义：12 种操作 + `ref` 临时代号 + `parentRef` + 必填 reason；planId = 系统对计划内容算确定性指纹（仿 `fnv1a` 先例），模型不产任何 ID。
- 校验器：对象存在性、消息属于本会话、`basedOnVersion` 对比 `projects.outline_version`。
- 风险重算：按 PRD 4.4 规则 + 现成输入（`user_edited` / `node_source` / `detail.origin`）；移动父节点后代全部计入。
- 执行：ChangeSet 先落 pending → 逐条应用 → 落 applied 的可重放补偿（本栈无跨语句事务）；跨表多步写下沉 Rust 命令（先例形态：`move_book_to_topic`，`src-tauri/src/lib.rs:1231`）。
- 写入占独立幂等 operation（仿 `taskId:scope:0` 子 operation 先例），崩溃恢复复用已完成结果，不重复写库。
- 撤销：以 ChangeSet 为单位，复用阶段 0.4 搬出的快照回滚算法，升级为持久化。
- 验收：单测覆盖幂等重放、版本冲突驳回、崩溃续跑；同一计划重复提交返回已存在 ChangeSet。

### 阶段 3 · 两线并行

**3a Agent 工具链与护栏**

- `read_outline` 工具：骨架档（章节/陈述/层级/待整理区/版本号 + 材料数、关系数、userEdited 元数据，**不含材料正文**）与详情档（nodeIds ≤ 8，三种触发条件写进描述）。
- `submit_canvas_change_plan` 工具：schema 按 PRD 13.7；输出 executed / pending / rejected / summary 契约。
- `FrozenTaskPacket` 扩字段（大纲骨架、候选观点）+ 大纲 Context Provider（取数在 `agentAnswerActor`，Provider 保持零 IO）+ 预算表档位。
- `AgentToolPolicy` 加开关位（**挂 policy，不挂调用点参数**——否则工具压缩后重建清单时工具消失）。
- `guards.ts` 拆动作类护栏：写工具豁免精确重复去重（幂等回执必须来自执行器）；`checkClosure` 收口对提交工具网开一面，保留最后一次提交机会。
- system prompt 三处增量（按 PRD 13.12）：工具清单两行、环境一行大纲存在性提示、「提炼到大纲」段落。
- 过程卡第三类措辞：`ResearchStageMode` 加 extract 档，`toolKindOf` 加第三类。
- 观点级向量召回：复用 `search_similar_clusters` 命令模式，embed 输入文本改为观点陈述（观点=簇后，改动比预期小）。
- 点击入口：`AgentRequest` 扩 extraction 载荷（目标主题 + 消息 ID + 用户补充要求），随 request 落库；对话入口不冻结范围，模型经 `read_conversation` 圈定。
- 评测：`outline-pipeline-lab` 的 COMBINED prompt 与 `outline-prompt-lab` 的 5 组样例迁入 `src/services/__evals__/`。
- 已知协议缺口（阶段 2b 遗留决策）：`merge_nodes`（合并两个既有观点）未进操作枚举——PRD 七章十二种里没有它，主流程的去重靠模型「读大纲后改为 append_material 到既有观点」覆盖。若评测发现模型确实需要合并两个既有观点，再补 op + 高风险规则。
- 验收：Agent Lab 里跑通「总结讨论 → 提交计划 → 低风险写入 + 高风险待确认」全链路；普通提问不触碰提炼工具。

**3b 大纲侧栏**

- 研究侧栏 Tab 壳（新建）：固定大纲 Tab + 单实例阅读 Tab，304/460 宽度，各自保留滚动/展开/阅读位置（现有 `ReaderDrawer` 改造为阅读 Tab 内容）。
- 大纲行改造：观点/问题双形态（问题低饱和暖色）、材料折叠数量入口、关系行（每条只在起点观点下显示一次）、点击关系行联动画布。
- 大纲编辑：改标题/陈述、新增观点/问题、拖调层级与兄弟顺序（写 sort_key/order_index）、移入移出待整理区。
- 待整理区呈现：大纲折叠区（改造现有 `__unassigned__` 合成章）+ 画布哨兵岛（给真 id、放回落点几何、特殊视觉）。
- 卡片双形态：`CanvasNode` 按 `node_kind` 分支样式（问题卡 `#FFF7EA`/`#E7BA78`）；材料展开复用 `card_expanded` 交互、内容源切到 `canvas_materials`，同步改 `estimateCanvasNodeSize` 估高。
- 验收：对照 PRD 12.2–12.5 与 `outline-2-0-canvas-demo` 的 DESIGN_SPEC 逐条过。

### 阶段 4 · 变更反馈 UI + 入口切换

- 变更摘要结果卡：仿 `ImportedBookCards` 先例（结构化事件透传 + 随消息落库），双态（已直接执行 + 撤销 / 待确认 + 确认应用/保留原状），结构参照 `outline-2-0-canvas-demo` 的 agent-change-card。
- 高风险内联预览确认（面板内无先例，最大的新 UI）：操作对象、当前位置、建议位置、前后差异、理由与风险说明；确认/保留走确定性命令，不调模型；待确认方案独立于任务恢复链加载（大纲/画布侧负责，不改 `recovery.ts`）。
- 变更标记：大纲变更点 + 画布绿边框（`7px #31905D`），按 ChangeSet 查询、跨会话可恢复；新链路运行时事件接管旧的「新」标 / 「识别中」骨架 / 「正在识别重复」条等 store 信号，避免画布静默失效。
- 按次撤销：ChangeSet 粒度，入口在结果卡与大纲。
- **入口切换**：`MessageBubble` 的「提炼到画布」`onExtract`、头部「总结讨论」按钮改指新 Agent 提炼任务；旧 `useCanvasExtract` 保留在仓库但不再被引用（一行可回滚的保险）。
- 验收：PRD 十章成功指标的体验项（变更可理解、一次操作可恢复、确认率可观测）；新旧切换开关演练一次回滚。

### 阶段 5 · 收尾

- **物理删除旧链路**（验收通过后）：8 个整删文件 + 5 个部分删除文件 + 对应测试；`cluster_embeddings` 停写留表标 legacy（仿 `agent_pending_decisions` 惯例，不写 DROP）；同步更新 `docs/architecture/services-ai.md`、`canvas.md`、`state-navigation.md`、`data-model.md`、`AGENTS.md`。
- **文章草稿生成**（零可借力但与其余全解耦）：选整纲或单章 → 大纲结构 + 观点 + 材料 + 范围内语义关系 → 流式生成草稿；预览/复制/导出 Markdown；待整理区与画布布局不进上下文。
- 验收：全仓 `pnpm tsc` + `pnpm test` 绿；架构文档与代码一致；MVP 八项对照 PRD 九章逐项勾验。

---

## 四、旧链路删除清单（阶段 5 执行，阶段 0 已做保护）

**整文件删除（8 + 测试）**：`ChatPanel/extractFlow.ts`、`ChatPanel/placement.ts`、`ChatPanel/landing.ts`、`ChatPanel/hooks/useCanvasExtract.ts`、`canvasPlacementService.ts`、`canvasDedupService.ts`、`clusterEmbeddingService.ts`、`prompts/placement.ts`、`prompts/clusterDedup.ts`、`prompts/dedup.ts` 及对应测试。

**部分删除（5）**：`canvasClusterDedupService.ts`（删判定层，repr 层与合并层已在阶段 0 搬出）、`cardExtractService.ts`（删提炼函数，留 mergeCards——已搬出）、`islandGroupingService.ts`（只删 `nearestIslandByText`）、`ChatPanel/types.ts`（删 ExtractUndo/SummarizeUndo，留 Anchor）、`llm/models.ts`（删 cardExtractLead/frameworkDims/placement/dedup/clusterDedup 任务名，留 island/relation/materialMerge）。

**UI 清理**：`ChatPanel.tsx` 总结按钮/分隔线/建议条/覆盖确认 Dialog、`MessageBubble.tsx` 动作条分支、`ChatEmptyState.tsx` 文案、`CanvasOverlays.tsx` 识别条（由新信号接管）。

**不删**：`canvas_edges`/关系服务全套、`cluster_merged_sources` 表及读写、`user_edited` 痕迹、`canvas/merge.ts` 软合并建议（另一套东西）、整理按钮链路。

## 五、风险清单

| 风险 | 对策 |
|---|---|
| Rust 事务执行器无画布先例，最大单体工作量 | 阶段 2b 最先动工；照 `move_book_to_topic` 形态；单测覆盖崩溃续跑 |
| 收口护栏不给提交工具留活路 → 「说写了没写」 | 阶段 3a 明确任务项 + 评测样例覆盖「预算见底时仍能提交」 |
| 高风险确认 UI 无先例 | 结构照 demo 的 agent-change-card；先做「全部应用/全部保留」两键，不做逐项勾选（PRD 八章已定） |
| 顺序翻转牵动整理/装箱/回收一片稠密代码 | 独立分支 + 现有 islandGrouping 测试兜底；拖岛不改章序作为验收硬条件 |
| 切换断层：旧卡无 ChangeSet，新撤销管不到 | 已知可接受；结果卡文案说明「本次撤销只覆盖 Agent 写入的内容」 |
| 部分删除阶段 tsc `noUnusedLocals` 连坐红 | 每批删除在 worktree 内跑全量 `pnpm test`（≈ CI）后再 push |

## 六、原型资产搬运清单

| 来源 | 搬什么 | 去处 |
|---|---|---|
| `prototypes/outline-pipeline-lab` | COMBINED prompt（提炼+定位一次调用）、五分支落位与校验函数思路 | 阶段 3a：system prompt 提炼段与执行器校验 |
| `prototypes/outline-prompt-lab` | 5 组样例 + 预期分支表 | 阶段 3a：`src/services/__evals__/` 评测集 |
| `prototypes/outline-2-0-canvas-demo` | DESIGN_SPEC 视觉表、agent-change-card 双态结构 | 阶段 3b/4：UI 实现参照 |
| `prototypes/outline-extract-demo` | 手改保护确认、快照撤销的交互结论 | 阶段 4：确认与撤销交互 |

（原型代码本身不进生产，全部按参照物使用。）
