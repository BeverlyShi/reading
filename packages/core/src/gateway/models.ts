/**
 * gateway/models.ts — 「任务 → 服务商 + 模型」与「助手可选模型 → 服务商 + 模型」的单一来源
 *
 * 换模型 / 换服务商只改这里（加服务商再在 providers/ 登记一行）；业务只声明任务名，
 * 助手只认 AgentModelId。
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

import { AGENT_MODEL_IDS, type AgentModelId } from '../agent.js';
import type { ProviderId } from './providers/index.js';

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
  provider: ProviderId;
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


// ── 助手（packages/agent，经 Pi 的模型目录发请求）──────────────────────────────

export interface AgentModel {
  provider: ProviderId;
  /** Pi 模型目录里的模型 id（runtime.getModel(provider, model)） */
  model: string;
  /** 助手下拉里的名字 */
  label: string;
}

/**
 * 助手下拉里的模型。界面与会话里存的是 AgentModelId（core/agent.ts），这里把它落到服务商和 Pi 模型 id；
 * 换服务商只改这张表，助手代码不动。
 */
export const AGENT_MODELS: Record<AgentModelId, AgentModel> = {
  'deepseek-flash': { provider: 'deepseek', model: 'deepseek-flash', label: 'V4.1 Flash' },
  'deepseek-v4-pro': { provider: 'deepseek', model: 'deepseek-v4-pro', label: 'V4 Pro' },
};

export const DEFAULT_AGENT_MODEL: AgentModelId = 'deepseek-flash';

export function isAgentModelId(id: string): id is AgentModelId {
  return (AGENT_MODEL_IDS as readonly string[]).includes(id);
}

/** 助手用到的服务商（去重），助手启动时逐个把 Key 交给 Pi */
export function agentProviders(): ProviderId[] {
  return [...new Set(AGENT_MODEL_IDS.map(id => AGENT_MODELS[id].provider))];
}


// ── 评测台（packages/mcp/src/eval，经 Pi 发请求）──────────────────────────────

export type EvalModelName = 'deepseek-flash' | 'claude';

/** 评测台 --model 的可选值落到哪家、哪个 Pi 模型 id（--model-id 可再覆盖）；Key 同样经 readProviderKey */
export const EVAL_MODELS: Record<EvalModelName, { provider: ProviderId; model: string }> = {
  'deepseek-flash': { provider: 'deepseek', model: AGENT_MODELS['deepseek-flash'].model },
  claude: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
};
