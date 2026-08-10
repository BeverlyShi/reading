/**
 * research/researcherCall.ts — 旧 Researcher 模型调用参数的冻结快照（**dev-only**）
 *
 * 阶段 6（§五-阶段6 第 1 项）：旧 Researcher 决策面已删除，本文件的调用服务
 * （createResearcherCallService / defaultCall）随之删除，生产链路零引用。
 *
 * 仍保留这两个常量的唯一原因：Prompt 实验台（services/__evals__/researchPromptLab.ts）按
 * 「单轮定格」重放历史研究轮时要复现当时的调用参数。它们是历史值的冻结快照，不再有生产
 * 消费者，也不该再被新代码引用。
 *
 * maxTokens 4000：submit_answer 的 answerDraft 是完整答案草稿，需要比普通工具决策大得多的余量
 * （对照 probeService 的 1600、plannerService 的 1200）。
 * 强制收口轮 800：收口产物只是给净室成文的要点大纲，不是最终答案本身。
 */

/** 旧 Researcher 正常研究轮的 maxTokens——见文件头注释。 */
export const RESEARCHER_CALL_MAX_TOKENS = 4000;

/** 旧 Researcher 强制收口轮的 maxTokens 硬帽——见文件头注释。 */
export const FORCED_CLOSURE_MAX_TOKENS = 800;
