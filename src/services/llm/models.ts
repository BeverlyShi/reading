/**
 * llm/models.ts — 「任务 → 服务商 + 模型」单一来源（吸收并取代原 deepseekModels.ts）
 *
 * 换模型 / 换服务商只改这张表；业务服务只声明任务名。
 * 历史沿革（原 deepseekModels.ts，BEV-129/S2）：
 * - 抽取类任务曾用 pro 底座但关思考——把 token 预算全留给 JSON 正文，
 *   规避「隐藏推理 token 吃额度 → 截断」的头号风险（关思考由各调用点传 thinking:false）。
 * - 对话 / 翻译 / 转写清洗用 flash：任务本质是「套格式」，flash 足够且更快。
 * - 主题分类（category）曾用 pro：BEV-189 验收反馈 flash 对「语义相近」判断过松
 *   （AI 新闻被归入脑科学），故一度升 pro。
 *
 * 2026-07-31：DeepSeek 发布 V4-Flash 正式版（deepseek-v4-flash-0731，结构尺寸与 Preview
 * 一致，重做后训练，Agent 能力基准超过 V4-Pro-Preview）。据此把全部任务统一收敛到 flash，
 * 上面几条「曾用 pro」的历史结论均已被这次统一覆盖。
 *
 * 回滚锚点：本次改动前指向 pro 的 8 个任务是 research、researcher、relation、placement、
 * dedup、clusterDedup、island、category。若验收发现质量滑坡需要回退，重新引入
 * `const PRO = 'deepseek-v4-pro';`，并把这 8 行的 model 改回 PRO 即可。
 *
 * 2026-08-03：基于 trace 实测，撤销 07-31 的全量降档，恢复降档前档位——flash 段实测
 * researcher 基本丧失自主收口能力（6 个 research run 中 5 个强制收口、4 个系统代提交，
 * 对照 pro 段 274 个 run 中系统代提交仅 5 个），answerReviewer 输出 token p50 从 151 跌到
 * 7、审查形同虚设。据此：上面「回滚锚点」的 8 个任务全部改回 PRO；answerReviewer 因
 * 数据定罪额外提档（降档前它就是 flash，属超出旧设定的一处，BEV-380 的降档结论作废）。
 * 仍留 flash 的任务里，answerComposer 有实测支撑（flash 下 compose 正常、闸门 0 fallback）；
 * 效果验证看评测平台「哨兵」页：系统代提交率、review 输出 token 是否回落到 pro 段水平。
 */

export type LlmTaskName =
  | 'chat'            // 书籍问答 Agent（aiChatService 探测轮）
  | 'research'        // 书籍问答 Agent（aiChatService 研究环）
  | 'researcher'      // Agent V2 Researcher Loop（agentV2/research/loopDriver，BEV-372：研究决策+
                       // 最终综合作答草稿同轮产出，曾用 pro；BEV-375 起是 investigate 分支唯一路径；
                       // 2026-07-31 起随全量降档改用 flash；2026-08-03 实测收口失败，单独提档回 pro）
  | 'evidenceSufficiencyJudge' // Agent V2 条件式证据充分性判官（纯 JSON 分类，flash 足够；
                       // P2-3：Action Resolver 已删除，判定不了/映射不出安全动作时改为原地
                       // 再问它一次，不再有第二个模型环节）
  | 'answerComposer'  // Agent V2 作答环定向修复/净室成文（agentV2/answer/repairServiceV2、
                       // composeServiceV2，BEV-364/376：长文生成，v1 Compose/Repair 已随固定
                       // 阶段链下线；BEV-380：pro 降 flash，省时延/成本，material 检出率待
                       // 后续 trace 验证；P0-1：语义 Review 一环（answerReviewer/answerReviewFix
                       // 两档）已随其整体删除，作答环现仅剩本档模型调用）
  | 'cardExtract'     // 回复→树形结论卡（cardExtractService）
  | 'cardExtractLead' // 提炼两段式第一段：定形态 + 出结论（BEV 两段式：短输出，
                       // 与 cardExtract 共享前缀吃缓存）
  | 'frameworkDims'   // 提炼两段式第二段·框架分支：抽维度（cardExtractService）
  | 'materialMerge'   // 融合重写：两份同话题材料 → 一份整合材料（canvas/materialMerge）
  | 'articleDraft'    // 大纲 → 文章草稿（articleDraftService，大纲 2.0 阶段 5）：单次长输出，
                       // 用户直读、无自动重试也无下游校验，档位跟质量敏感那批走 pro
  | 'relation'        // 跨簇关系判定（canvasRelationService）
  | 'placement'       // 新簇落位（canvasPlacementService）
  | 'dedup'           // 卡片去重（canvasDedupService）
  | 'clusterDedup'    // 簇级去重分类（canvasClusterDedupService）
  | 'island'          // 分岛聚类（islandGroupingService）
  | 'category'        // 主题分类（lightweightAiService）
  | 'translate'       // 选区翻译（translationService）
  | 'summary'         // Agent V2 滚动摘要（agentV2/summary，BEV-362：套 Schema，flash 足够）
  | 'transcriptClean' // 转写清洗：补标点+分段（transcriptionService）
  | 'chunkContext'    // Contextual Retrieval 定位上下文生成（contextAnnotationService，BEV-377
                       // 第三步：套模板短输出，flash 足够，靠 DeepSeek 前缀缓存控成本）
  | 'evalJudge'       // 覆盖集评测判官（investmentCoverageJudge，A4：判分独立于生产链路，
                       // 上 pro 档换取判分与人工判断的一致性，不随生产链路的降档决策联动）
  | 'agentLab'        // dev-only Agent Lab 可观测 demo（AgentLabPage）：验证 flash 驱动
                       // 真 agent 循环（模型自主发 tool_use）的能力，不接生产链路
  | 'agentScope'      // Agent V2 本轮检索范围解析（agentV2/context/taskScopePrompt，方案 §4.3）：
                       // 提问后、循环前的一次短 JSON 调用，只给「范围建议」，验真在代码侧；
                       // 挡在用户提问与首轮检索之间，档位与摘要同级（便宜快的那档）
  | 'agentResearch';  // Agent V2 生产 agent 循环（agentV2/agent/agentDriver）：检索与成文
                       // 合并成一次循环，逐轮流式；档位与 agentLab 一致（flash）

export interface TaskModel {
  provider: 'deepseek';
  model: string;
}

const FLASH = 'deepseek-v4-flash';
// PRO：2026-08-03 撤销全量降档后恢复常驻（见头注释）；evalJudge 的档位独立由测评准确性
// 诉求决定，与生产链路档位决策无关。
const PRO = 'deepseek-v4-pro';

export const TASK_MODELS: Record<LlmTaskName, TaskModel> = {
  chat:            { provider: 'deepseek', model: FLASH },
  research:        { provider: 'deepseek', model: PRO },
  researcher:      { provider: 'deepseek', model: PRO },
  evidenceSufficiencyJudge: { provider: 'deepseek', model: FLASH },
  answerComposer:  { provider: 'deepseek', model: FLASH },
  // 提炼三段整体降档 FLASH（验收期实验）：两段式的收益主要来自结构（不等 blocks），
  // 降档是叠加在结构收益上的第二个变量。若验收发现结论质量下滑（conclusion 变成主题词
  // 复述而非完整判断句）、或形态判别失准，想先提档回 pro 验证的话改回这三行即可
  // （此三行的降档早于 07-31 全量降档、属独立实验，2026-08-03 撤销全量降档时未连带恢复）。
  // ⚠️ cardExtract 是共享任务名：多轮总结（extractCards，开 thinking）也走它，本次一并降档。
  // 整合重写（mergeCards）已另立任务名 materialMerge，档位照抄 cardExtract。
  cardExtract:     { provider: 'deepseek', model: FLASH },
  cardExtractLead: { provider: 'deepseek', model: FLASH },
  frameworkDims:   { provider: 'deepseek', model: FLASH },
  materialMerge:   { provider: 'deepseek', model: FLASH },
  articleDraft:    { provider: 'deepseek', model: PRO },
  relation:        { provider: 'deepseek', model: PRO },
  placement:       { provider: 'deepseek', model: PRO },
  dedup:           { provider: 'deepseek', model: PRO },
  clusterDedup:    { provider: 'deepseek', model: PRO },
  island:          { provider: 'deepseek', model: PRO },
  category:        { provider: 'deepseek', model: PRO },
  translate:       { provider: 'deepseek', model: FLASH },
  summary:         { provider: 'deepseek', model: FLASH },
  transcriptClean: { provider: 'deepseek', model: FLASH },
  chunkContext:    { provider: 'deepseek', model: FLASH },
  evalJudge:       { provider: 'deepseek', model: PRO },
  agentLab:        { provider: 'deepseek', model: FLASH },
  agentScope:      { provider: 'deepseek', model: FLASH },
  agentResearch:   { provider: 'deepseek', model: FLASH },
};

/** 抽取层 max_tokens：富节点 sections 更长，由 4096 上调留足空间（沿自原 deepseekModels） */
export const EXTRACT_MAX_TOKENS = 8192;

/**
 * 文章草稿（articleDraft）的 max_tokens。整纲成文是本仓库最长的一次输出，
 * 8192 约合 5000+ 汉字；再长的大纲靠上下文侧的材料预算收口，不靠这里放宽。
 */
export const ARTICLE_DRAFT_MAX_TOKENS = 8192;

/**
 * 两段式第一段（cardExtractLead）的 max_tokens。不能更小：解析层允许 CONCLUSION_MAX=120 /
 * SUMMARY_MAX=200 字，且 callModel 对 finishReason==='length' 是直接抛错而非降级，256 太贴脸。
 */
export const LEAD_MAX_TOKENS = 512;
