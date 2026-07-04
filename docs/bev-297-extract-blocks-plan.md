# BEV-297(收窄版)改动清单:提炼落卡改产出「结论 + 摘要 + 积木」卡

> 范围(已与产品确认):只换提炼链路的产出与 prompt,渲染复用 CanvasNode;
> 追问血缘解绑、漂移横幅、存量迁移**不做**。存量 archetype 卡照旧渲染,旧代码不删。
> 连带必改(否则功能断裂):三个 prompt 一起换、撞卡整合重写、validateSection 扩展。

## PR1 — 数据与类型地基(纯底层,无 UI 变化)

| 文件 | 改动 |
|---|---|
| `src/services/canvasService.ts:43-49` | Section 各类型加可选 `id: string`;`SectionTimeline` 加可选 `loop: string` |
| `src/services/canvasService.ts:322-368` | `validateSection`:保留/补发块 `id`(现在会剥掉未知字段——不改则 id 静默丢失);校验 `timeline.loop` |
| `src/components/ConversationCanvas/CanvasNode.tsx` | SectionBody/SectionBodyEditor 的 timeline 分支渲染 `loop`(回环说明,样式对齐 ConclusionCardNode 的 LoopNote);其余零改动 |
| 测试 | validateSection 新增用例:id 保留、loop 通过、未知字段仍剥除 |

## PR2 — 提炼链路换血(prompt + 解析 + 落库)

**三个 prompt 全部换成 `{conclusion, summary, blocks}` 输出**
(2026-07-04 更新:PR #415 已把 prompt 集中到 `src/services/prompts/cardExtract.ts`,调用改走 `llm/llmClient.chatComplete`,超时重试在 llmClient 内统一):

| 位置 | 改动 |
|---|---|
| `prompts/cardExtract.ts` SYSTEM_PROMPT | 换 v3 定稿 prompt(prototype-followup-interaction.html 第六节),**timeline 改为输出 `steps: [{time, label}]`**(与存储同形,不写拆分规则) |
| `prompts/cardExtract.ts` CARDS_SYSTEM_PROMPT | 外层 `{cards:[...]}` 不变,单卡形状换成 conclusion/summary/blocks |
| `prompts/cardExtract.ts` MERGE_SYSTEM_PROMPT | 重写:输入输出都改为新卡形状(结论行整合 + 积木合并去重) |
| `cardExtractService.ts`(RawCard/normalize*) | 解析层重写:`content→body` 改名、timeline steps→items、块补 id、未知类型降级 text、扁平强制;conclusion 缺失兜底用 topic,再缺 = 提炼失败走重试 |
| `cardExtractService.ts` callModel(`:186` chatComplete) | **调用封装不动**。BEV-298 的超时+重试已随 #415 收进 llmClient,确认参数未回退即可 |

**落库翻译**(`src/components/ChatPanel/landing.ts`):

| 位置 | 改动 |
|---|---|
| `:145-146` | 停写 `cluster.headline` / 停写版式语义的 archetype;cluster.title 照写(簇标题不变) |
| `:159` | 一卡一行:`node.label = conclusion`,`detail_json = { role, summary, sections }`;停写 slot/order_index |
| 落库函数 | 复用 `canvasService.ts:1223 insertNode`(手动建卡同一条路,source 标 ai) |

**撞卡判定**(`src/services/canvasClusterDedupService.ts`):

- `:40-47 reprOf`(title + nodeLabels)对新卡天然成立(label=结论),词面召回 `:73-83` 预计不用改,**跑用例确认**;
- 整合调用点适配新 MERGE prompt;
- `clusterEmbeddingService.ts:87-121` 检查 embedding 文本是否拼了 headline,是则改拼 label。

## PR3 — 装配与渲染接线

| 文件 | 改动 |
|---|---|
| `src/components/ConversationCanvas/hooks/useCanvasNodes.ts:124-171` | 新增第三分支:新模型簇 → 成员节点渲成 `canvasNode`(挂 NodeTools 追问/删除、编辑走既有 onSaveNode);既有两分支(conclusionCard / 旧图 pill)不动 |
| 同上 + 岛排版 hook | 簇框高度估算适配 canvasNode 尺寸(248/272px、折叠仅标题+摘要),防簇框兜不住或大留白 |
| `src/components/ChatPanel/hooks/useCanvasExtract.ts:81-86, 159-207` | 提炼/总结入口透传新卡结构;chip label 读卡结论(node.label) |

**开放决策(动工前拍板):新模型簇的判别标记。** 推荐:过渡期在现有 `archetype` 列写哨兵值 `'card'`(零迁移、判别明确;存量迁移完成后停写)。备选:加 migration 新列(更干净但动库)。

## PR4 — 回归与文档(随各 PR 或收尾)

- 更新测试:`cardExtractService.test.ts`(新 JSON 形状/降级/兜底)、`canvasClusterDedupService.test.ts`(新卡 repr)、装配分支用例
- 手工回归:提炼单卡/多轮总结/撞卡整合三条路;新卡的追问、编辑、删除、簇内拖动
- 同步架构文档:`canvas.md`、`services-ai.md`、`data-model.md`(push 钩子会拦)

## 明确不做(防范围蔓延)

- 不删 ConclusionCardNode 及遗留版式渲染(存量卡靠它)
- 不做存量迁移、追问血缘边、漂移确认横幅(BEV-297 后续 PR)
- 不动 BEV-295 胶囊/子簇、BEV-296 落位判定逻辑

## 风险登记

1. timeline prompt 形状改动(steps 带 time/label)未经原型 AI 测评验证 → PR2 里先跑一轮真实提炼样本再合
2. 簇框尺寸估算是历史 bug 高发区(BEV-295 有前科)→ PR3 单独验收
3. blocks 下限 1→0、「积木不得复述结论」两条 prompt 微调**先不加**,按原型结论「见症状再调」
