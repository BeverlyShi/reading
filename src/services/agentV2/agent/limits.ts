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

/**
 * 工具上下文压缩的触发阈值（估算口径的「下一轮预计 input tokens」）：超过它才把旧工具原文
 * 换成回执。用预计输入而不是累计 usage——决定这一轮贵不贵的是这一轮要发多少，不是历史总和。
 *
 * 起点值，待评测校准，不照搬其他模型的参数：本产品一轮请求的常规体积是 system + 摘要
 * （约 1000）+ 近期原文（约 2000）+ 若干条检索结果，两三轮之内够不到这个数，压缩只在
 * 长任务后半程发生。
 */
export const TOOL_CONTEXT_COMPACT_THRESHOLD_TOKENS = 24_000;

/**
 * 压缩时保留原文的最近工具组数（方案 §5「实验组起点」）。最近几组是模型正在推理的材料，
 * 压掉它等于让它对着自己刚拿到的东西发呆；更早的组它通常只需要记得"查过、结论是什么"。
 * 同样是起点值，待评测校准。
 */
export const KEEP_RECENT_TOOL_GROUPS = 3;

/**
 * 单次 import_to_bookshelf 最多处理几条来源。
 *
 * 这一档比「一次运行能导几次」重要得多：整批导入有 8 秒超时闸，超时之后**剩下的条目全部
 * 转后台串行执行、逐条弹提示**。模型误判塞进 50 条，工具早就返回、答案早就说完，后台还在
 * 接下来几分钟里一条条改用户的书架、刷 50 个提示——而对话已经结束了，用户无从叫停。
 *
 * 10 条是常识量级的上限（真要批量导书该走书架的「导入内容」，那里有进度与取消）。
 */
export const MAX_IMPORT_SOURCES = 10;

/**
 * 一次运行里 import_to_bookshelf 的调用次数上限。
 *
 * 与检索预算不同，它**不触发强制收口**：收口的语义是「基于已有证据作答」，为一次写操作
 * 把整轮对话掐停是另一回事（见 guards.ts）。超限只拦这一次调用，循环照常走完。
 */
export const MAX_IMPORT_CALLS = 4;

export interface AgentLimits {
  maxRounds: number;
  maxSearchCalls: number;
  maxPageReads: number;
  tokenHardCap: number;
  /** 写操作的次数上限；缺省即 MAX_IMPORT_CALLS（新增维度，不强迫既有调用点补声明） */
  maxImportCalls?: number;
}

export const DEFAULT_AGENT_LIMITS: AgentLimits = {
  maxRounds: MAX_ROUNDS,
  maxSearchCalls: MAX_SEARCH_CALLS,
  maxPageReads: MAX_PAGE_READS,
  tokenHardCap: TOKEN_HARD_CAP,
  maxImportCalls: MAX_IMPORT_CALLS,
};
