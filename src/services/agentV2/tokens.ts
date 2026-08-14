/**
 * tokens.ts — Agent V2 集中式确定性 token 估算（BEV-362）
 *
 * 决策（BEV-362）：本阶段不接 tokenizer，用确定性字符估算做「稳定裁剪」。
 * 需求用的是「约 2400」「约 1600~2000」「软上限」——Context Builder 需要的是稳定裁剪、
 * 不是计费级精确。禁止业务代码散落 text.length / 4；一切阈值判断走本模块，
 * 未来换 tokenizer 只改这一处。
 *
 * 估算法：CJK 字符≈1 token/字；其余（英文/数字/标点/空白）按 ~4 字符/token。
 * 用码点区间判定 CJK，源码保持纯 ASCII，避免编码歧义。
 */

import type { ConversationTurn, RollingSummary } from './protocol';

/** 非 CJK 字符每 token 约占的字符数（英文/数字/标点的经验值） */
const CHARS_PER_TOKEN_NON_CJK = 4;

/** 每轮对话的 role 前缀固定开销（估算口径，改这里即可同步全部裁剪逻辑） */
const ROLE_OVERHEAD_TOKENS = 4;

/**
 * 判定码点是否按「每字约 1 token」计（CJK/中日韩相关区段）。
 * 含增补平面：CJK 扩展 B~F、兼容表意补充、以及 emoji —— 这些字符每个至少 1 token，
 * 若按非 CJK 的 4 字符/token 计会低估 4 倍，导致裁剪后真实 prompt 溢出上下文。
 */
function isCjkCodePoint(code: number): boolean {
  return (
    (code >= 0x3000 && code <= 0x303f) ||   // CJK 符号与标点
    (code >= 0x3040 && code <= 0x30ff) ||   // 平假名 + 片假名
    (code >= 0x3400 && code <= 0x4dbf) ||   // CJK 扩展 A
    (code >= 0x4e00 && code <= 0x9fff) ||   // CJK 统一表意
    (code >= 0xac00 && code <= 0xd7af) ||   // 韩文音节
    (code >= 0xf900 && code <= 0xfaff) ||   // CJK 兼容表意
    (code >= 0xff00 && code <= 0xffef) ||   // 全角/半角形式
    (code >= 0x1f000 && code <= 0x1ffff) || // emoji 与符号增补
    (code >= 0x20000 && code <= 0x3ffff)    // CJK 扩展 B~F + 兼容表意补充
  );
}

/** 估算一段文本的 token 数（确定性、可替换）。空串返回 0 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let total = 0;
  for (const ch of text) {
    total += 1;
    if (isCjkCodePoint(ch.codePointAt(0)!)) cjk += 1;
  }
  return cjk + Math.ceil((total - cjk) / CHARS_PER_TOKEN_NON_CJK);
}

/** 单轮对话的 token 成本（内容 + role 前缀固定开销）——所有裁剪逻辑共用此口径 */
export function estimateTurnTokens(turn: ConversationTurn): number {
  return estimateTokens(turn.content) + ROLE_OVERHEAD_TOKENS;
}

/** 估算若干对话轮的 token 总量 */
export function estimateConversationTokens(turns: ConversationTurn[]): number {
  return turns.reduce((sum, turn) => sum + estimateTurnTokens(turn), 0);
}

/**
 * 一条待估算的模型消息的最小结构形状。刻意不复用 llm/types 的 LlmMessage：本模块是
 * agentV2 的估算底座，反向依赖 llm 层只为一个类型不值当；结构化最小形状让任何近似
 * OpenAI 消息形状的对象都能直接传进来（LlmMessage 结构上天然满足）。
 */
export interface EstimatableMessage {
  content?: string | null;
  tool_calls?: unknown;
}

/**
 * 估算一整个 prompt（messages 数组）的 token 总量：Σ(正文 + tool_calls 序列化 + role 开销)。
 *
 * 为什么要它：模型真实 promptTokens 只有调用成功才拿得到，而「prompt 到底有多大、
 * 大在哪一段」恰恰是调用超时/截断时最需要的信息。这份估算与 estimateTokens 同口径，
 * 在调用前就能算出来，失败调用也留得下痕迹。tool_calls 必须计入——研究环 assistant 轮
 * 的正文常常为空，全部体积都在工具调用参数里，漏掉它等于把研究环估成 0。
 */
export function estimateMessagesTokens(messages: EstimatableMessage[]): number {
  let total = 0;
  for (const message of messages) {
    total += estimateTokens(message.content ?? '');
    if (message.tool_calls !== undefined && message.tool_calls !== null) {
      total += estimateTokens(JSON.stringify(message.tool_calls) ?? '');
    }
    total += ROLE_OVERHEAD_TOKENS;
  }
  return total;
}

/** 估算摘要 state 的 token 量（按序列化 JSON 的文本规模）——裁剪逻辑直接用这个 */
export function estimateStateTokens(state: RollingSummary['state']): number {
  return estimateTokens(JSON.stringify(state));
}

/** 估算滚动摘要的 token 量 */
export function estimateRollingSummaryTokens(summary: RollingSummary): number {
  return estimateStateTokens(summary.state);
}

export interface TruncatedText {
  text: string;
  truncated?: true;
}

/**
 * 按估算口径裁剪；截断必须显式标记，否则模型会把残段当全文去「解释这段」。
 *
 * [BEV-363] 原在 probe/payload.ts。研究 payload 也要裁剪，而 research → probe 的依赖
 * 是错的方向：裁剪本就属于本模块（「一切阈值判断走本模块」）。
 */
export function clampText(text: string, maxTokens: number): TruncatedText {
  if (estimateTokens(text) <= maxTokens) return { text };
  // 估算对前缀单调，按当前字符/token 比例先裁一刀，再逐步收紧
  let chars = Math.max(1, Math.floor(text.length * (maxTokens / estimateTokens(text))));
  while (chars > 1 && estimateTokens(text.slice(0, chars)) > maxTokens) {
    chars = Math.floor(chars * 0.9);
  }
  return { text: `${text.slice(0, chars)}…`, truncated: true };
}

/**
 * 按 Unicode 码点截断，绝不切开 UTF-16 代理对。
 *
 * 为什么需要它：`text.slice(0, n)` 按 UTF-16 码元切，落点正好在代理对中间时会留下一个孤立的
 * 高位代理（U+D800~U+DBFF）。这种半个字符会被 JSON 序列化成 \uD83D 之类的孤儿转义、被模型
 * 侧渲染成替换符，更糟的是引文验真按归一化子串比对时，截断出的引文与原文对不上。凡是
 * 「截断后还要拿去比对/展示」的文本，都必须走这里而不是裸 slice。
 *
 * max<=0 返回空串；max 大于文本码点数时原样返回。
 */
export function sliceByCodePoints(text: string, max: number): string {
  if (max <= 0) return '';
  let index = 0;
  let count = 0;
  while (index < text.length && count < max) {
    const code = text.codePointAt(index)!;
    index += code > 0xffff ? 2 : 1;
    count += 1;
  }
  return text.slice(0, index);
}

/**
 * 估算误差记录：用模型真实 promptTokens 校准估算，仅供后续评测，不影响正确性。
 * differenceRatio = (actual - estimated) / actual，actual<=0 时为 0。
 */
export interface TokenEstimateSample {
  estimatedTokens: number;
  actualPromptTokens: number;
  differenceRatio: number;
}

export function tokenEstimateSample(
  estimatedTokens: number,
  actualPromptTokens: number,
): TokenEstimateSample {
  const differenceRatio = actualPromptTokens > 0
    ? (actualPromptTokens - estimatedTokens) / actualPromptTokens
    : 0;
  return { estimatedTokens, actualPromptTokens, differenceRatio };
}

/**
 * 阈值（估算口径，非精确 token）。精确 tokenizer 与阈值校准放到后续 Token 预算/评测阶段。
 */
export const TOKEN_BUDGET = {
  /**
   * 近期逐字上下文超过此值 → 触发滚动摘要。**恒等于 recentMax**：两者一旦分开，
   * 就会出现一条「已被逐字窗口挤出、又还没到摘要触发线」的记忆黑带——那段对话既不在
   * prompt 里、也没进摘要，用户眼里就是凭空失忆。改一个必须同时改另一个。
   */
  summaryTrigger: 6000,
  /** 移出旧轮后近期原文回落目标（不卡死在上下界） */
  recentTarget: 1800,
  /**
   * 探测上下文中近期原文软上限。按中文约 1 字 1 token 估算，2000 只装得下一两条长回答
   * ——多轮追问里「上一轮到底说了什么」几乎必然被砍掉，故提到 6000。
   */
  recentMax: 6000,
  /** 滚动摘要软上限，超限执行确定性裁剪 */
  summaryMax: 1000,
  /**
   * A3-b：喂给摘要模型的**单条**挤出消息上限。一条粘贴进来的长文（整章书摘、报错日志）
   * 能顶掉整个摘要输入预算，甚至直接超出模型上下文让整轮摘要失败——摘要只需要认出
   * 「这轮在说什么」，不需要读完原文，故单条先截断带标记（clampText）再入批。
   */
  summaryTurnMax: 800,
  /**
   * A3-b：一次摘要模型调用的输入总预算（挤出段部分）。超出就切成连续多批串行叠加，
   * 而不是把整段塞进一次调用——见 maintenance.ts splitBatches。
   */
  summaryInputMax: 3000,
  /**
   * BEV-361：探测 payload 中选区正文的上限。库里存全量（作答层要用），
   * 只在组装探测 payload 时裁剪——探测只需要认出指代对象，不需要读完整段。
   */
  selectionMax: 600,
  /**
   * BEV-363：研究 payload 中单条检索命中的 snippet 上限。Supervisor 不止判相关性，
   * 还要判问题是否已解决，snippet 太短会把回答问题的那句话切掉、导致误判 in_progress
   * 逐轮空转（见「研究环督导空转与证据边界直出」方案）。书内命中的 snippet 需要能承载
   * 整段原文才够支撑 resolved 判断，故当年与 searchBooks.ts 的摘录上限同步提到 800；
   * web 命中的 snippet 由供应商生成，本来就短，不受此值影响。
   *
   * 注：本值当前无任何消费方（v1 固定阶段链删除后的遗留）；searchBooks.ts 的摘录上限已改为
   * 逐名次预算 SNIPPET_BUDGET_BY_RANK，两者不再有同步关系。
   */
  researchSnippetMax: 800,
  /**
   * BEV-363：Planner payload 中单个资源 label 的上限。书名多数很短，但 topic 展开出的
   * 书名由用户自己命名，长度不可控。
   */
  resourceLabelMax: 40,
  /**
   * BEV-364：作答环 Compose/Repair payload 中单条证据引文（BookEvidence.quote /
   * WebEvidence.excerpt）的上限。ledger 条数本身不裁（决策四）——这里裁的是单条引文的
   * 篇幅，模型只需判断证据支持什么，逐字原文由 renderAnswer.ts 在 finalize 时从
   * ledger 取全文渲染，不经过这次截断。
   */
  answerQuoteMax: 400,
} as const;
