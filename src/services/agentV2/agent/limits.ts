/**
 * agent/limits.ts — agent 循环的上限常量（硬切阶段 3，方案 §2.6）
 *
 * 单独成文件而非塞进驱动器：上限是「驱动器、护栏、装配层、Lab 面板」都要读的共享口径，
 * 写在任一实现文件里都会让其余几个反向依赖实现（同 research/limits.ts 的取舍）。
 *
 * 上限只做代码常量，不做用户可调设置项——单人产品，调参走 Agent Lab。
 */

/** 模型调用的最大轮数（含被护栏强制收口的那一轮） */
export const MAX_ROUNDS = 8;

/** search_book + search_web 的合计调用上限（去重拦下的调用不计入） */
export const MAX_SEARCH_CALLS = 12;

/**
 * fetch_url 的调用上限，与检索次数分开计。
 * 分开的理由：读页是「一次调用吃掉几千字上下文」的动作，与检索不是同一种成本；
 * 混在一个池子里，几次读页就能把检索预算吃干，模型再想换个角度搜也没有额度了。
 */
export const MAX_PAGE_READS = 6;

/**
 * 单题 token 硬顶（每轮 usage.totalTokens 累加）：最后防线，不是常规护栏。
 * 行为护栏（轮数/检索次数/读页数）挡不住「每轮都很肥」的极端题（连续 fetch 多个长网页），
 * 硬顶只防失控。触顶行为与预算耗尽一致：注入收口指令 + toolChoice:'none'，不掐断丢弃。
 *
 * 200_000 是宽松占位值，日常永远碰不到；验收期按成本表定（参考验收集最贵题的 2~3 倍）。
 */
export const TOKEN_HARD_CAP = 200_000;

/**
 * 终局探测缓冲阈值（字符）：流式文本增量攒够这么多、或遇到首个换行，才开始当答案外流。
 * 模型可能先输出一小段文本再发 tool_call，这段缓冲就是给它「反悔」的窗口——工具轮的前置
 * 文本通常很短，攒 80 字符几乎不伤害真终局轮的首字延迟。
 */
export const ANSWER_BUFFER_CHARS = 80;

export interface AgentLimits {
  maxRounds: number;
  maxSearchCalls: number;
  maxPageReads: number;
  tokenHardCap: number;
}

export const DEFAULT_AGENT_LIMITS: AgentLimits = {
  maxRounds: MAX_ROUNDS,
  maxSearchCalls: MAX_SEARCH_CALLS,
  maxPageReads: MAX_PAGE_READS,
  tokenHardCap: TOKEN_HARD_CAP,
};
