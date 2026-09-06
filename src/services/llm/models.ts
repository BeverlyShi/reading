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
  | 'chat'            // 已退役：内置书籍问答 Agent 的探测轮
  | 'research'        // 已退役：内置书籍问答 Agent 的研究环
  | 'researcher'      // 已退役：内置 Agent 的 Researcher Loop
  | 'evidenceSufficiencyJudge' // 已退役：内置 Agent 的证据充分性判官
  | 'answerComposer'  // 已退役：内置 Agent 作答环的定向修复/净室成文
  | 'category'        // 主题分类（lightweightAiService）
  | 'translate'       // 选区翻译（translationService）
  | 'summary'         // 已退役：内置 Agent 的滚动摘要
  | 'transcriptClean' // 转写清洗：补标点+分段（transcriptionService）
  | 'chunkContext'    // Contextual Retrieval 定位上下文生成（contextAnnotationService，BEV-377
                       // 第三步：套模板短输出，flash 足够，靠 DeepSeek 前缀缓存控成本）
  | 'evalJudge'       // 覆盖集评测判官（investmentCoverageJudge，A4：判分独立于生产链路，
                       // 上 pro 档换取判分与人工判断的一致性，不随生产链路的降档决策联动）
  | 'agentResearch';  // 已退役：内置 Agent 的生产循环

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
  category:        { provider: 'deepseek', model: PRO },
  translate:       { provider: 'deepseek', model: FLASH },
  summary:         { provider: 'deepseek', model: FLASH },
  transcriptClean: { provider: 'deepseek', model: FLASH },
  chunkContext:    { provider: 'deepseek', model: FLASH },
  evalJudge:       { provider: 'deepseek', model: PRO },
  agentResearch:   { provider: 'deepseek', model: FLASH },
};

