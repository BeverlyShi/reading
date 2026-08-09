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
  | 'probe'           // Agent V2 探测环（agentV2/probe，BEV-361：不开 thinking，flash 足够）
  | 'researcher'      // Agent V2 Researcher Loop（agentV2/research/loopDriver，BEV-372：研究决策+
                       // 最终综合作答草稿同轮产出，曾用 pro；BEV-375 起是 investigate 分支唯一路径；
                       // 2026-07-31 起随全量降档改用 flash；2026-08-03 实测收口失败，单独提档回 pro）
  | 'evidenceSufficiencyJudge' // Agent V2 条件式证据充分性判官（纯 JSON 分类，flash 足够）
  | 'actionResolver'  // Agent V2 可选取证动作解析器（agentV2/research/actionResolver，WP-13：
                       // 只在 Gate 意图无法映射或首次 no-revision 换向时被问一次，输出是单个
                       // 取证动作的短 JSON，不判充分性、不提交答案——任务形态与
                       // evidenceSufficiencyJudge 同类，故同档 flash）
  | 'answerComposer'  // Agent V2 作答环定向修复（agentV2/answer/repairServiceV2，BEV-364/376：长文生成，
                       // v1 Compose/Repair 已随固定阶段链下线，现仅 repairServiceV2 在用；
                       // BEV-380：pro 降 flash，省时延/成本，material 检出率待后续 trace 验证）
  | 'answerReviewer'  // Agent V2 作答环语义审查（BEV-364/376：判"证据是否真正支持主张"；
                       // BEV-380：pro 降 flash，省时延/成本，material 检出率待后续 trace 验证；
                       // 2026-08-03 实测审查空转，单独提档回 pro）
  | 'answerReviewFix' // Agent V2 作答环审查输出 JSON 修正（answer/reviewServiceV2.ts：解析/协议
                       // 校验失败但有原始文本时的轻量修正调用，不重跑完整审查，flash 足够）
  | 'answerDirect'    // Agent V2 作答环 direct 路径（BEV-364：探测已判定无需查证的简单转述/对话，flash 足够）

  | 'cardExtract'     // 回复→树形结论卡（cardExtractService）
  | 'cardExtractLead' // 提炼两段式第一段：定形态 + 出结论（BEV 两段式：短输出，
                       // 与 cardExtract 共享前缀吃缓存）
  | 'frameworkDims'   // 提炼两段式第二段·框架分支：抽维度（cardExtractService）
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
  | 'evalJudge';      // 覆盖集评测判官（investmentCoverageJudge，A4：判分独立于生产链路，
                       // 上 pro 档换取判分与人工判断的一致性，不随生产链路的降档决策联动）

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
  probe:           { provider: 'deepseek', model: FLASH },
  researcher:      { provider: 'deepseek', model: PRO },
  evidenceSufficiencyJudge: { provider: 'deepseek', model: FLASH },
  actionResolver:  { provider: 'deepseek', model: FLASH },
  answerComposer:  { provider: 'deepseek', model: FLASH },
  answerReviewer:  { provider: 'deepseek', model: PRO },
  answerReviewFix: { provider: 'deepseek', model: FLASH },
  answerDirect:    { provider: 'deepseek', model: FLASH },
  // 提炼三段整体降档 FLASH（验收期实验）：两段式的收益主要来自结构（不等 blocks），
  // 降档是叠加在结构收益上的第二个变量。若验收发现结论质量下滑（conclusion 变成主题词
  // 复述而非完整判断句）、或形态判别失准，想先提档回 pro 验证的话改回这三行即可
  // （此三行的降档早于 07-31 全量降档、属独立实验，2026-08-03 撤销全量降档时未连带恢复）。
  // ⚠️ cardExtract 是共享任务名：多轮总结（extractCards，开 thinking）与 same_as 整合
  // 重写（mergeCards）也走它，本次一并降档。要单独保留 merge 的档位需另立任务名。
  cardExtract:     { provider: 'deepseek', model: FLASH },
  cardExtractLead: { provider: 'deepseek', model: FLASH },
  frameworkDims:   { provider: 'deepseek', model: FLASH },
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
};

/** 抽取层 max_tokens：富节点 sections 更长，由 4096 上调留足空间（沿自原 deepseekModels） */
export const EXTRACT_MAX_TOKENS = 8192;

/**
 * 两段式第一段（cardExtractLead）的 max_tokens。不能更小：解析层允许 CONCLUSION_MAX=120 /
 * SUMMARY_MAX=200 字，且 callModel 对 finishReason==='length' 是直接抛错而非降级，256 太贴脸。
 */
export const LEAD_MAX_TOKENS = 512;
