/**
 * llm/dsmlGuard.ts — DSML 工具标记泄漏的总闸门防线（检测 / 剥离 / 抢救 / 流式过滤）
 *
 * 背景：DeepSeek 模型偶发把工具调用写成走样的 DSML 标记（如
 * `<｜DSML｜tool_calls>...<｜DSML｜invoke name="search_book_content">...`），
 * 服务端解析不了就当普通正文原样返回/流出——用户会看到满屏乱码（线上多次复现：
 * BEV-297、fix/code-review-20260704 二次评审后又现）。逐调用点补 tools 声明只能降
 * 低概率，**不能保证模型不把标记写进正文**。本模块在 llmClient 唯一入口统一兜底：
 *   1. containsDsml / stripDsml —— 识别与剥离，保证乱码永不透出给业务层；
 *   2. salvageDsmlToolCalls —— 从泄漏标记里解析出模型本想发起的调用，转成标准
 *      LlmToolCall 交回正常 tool 路径执行（拦截并抢救，用户无感知）；
 *   3. DsmlStreamFilter —— 流式场景逐 token 过滤：暂扣可能是标记开头的片段，
 *      确认为标记后整段截留，绝不吐给 onDelta。
 */

import type { LlmToolCall } from './types';

// 标记形如 <｜DSML｜tool_calls> / </｜DSML｜invoke>；竖线可能是全角 ｜(U+FF5C) 或
// 半角 |，出现 1~2 根（模型输出走样时数量不稳）。检测特征取「< + 竖线 + DSML」。
const DSML_MARK_RE = /<\/?[｜|]{1,2}DSML[｜|]{1,2}/;

// 流式暂扣窗口：标记前缀（如 `</｜｜DSML｜｜`）最长约 12 字符，取 24 留足余量，
// 保证标记不会被切在「已吐出/待检查」边界两侧而漏网。
const HOLDBACK_CHARS = 24;

/** 文本里是否含 DSML 工具标记（任意位置、开闭标记均算） */
export function containsDsml(text: string): boolean {
  return DSML_MARK_RE.test(text);
}

/**
 * 剥离 DSML 标记，返回可安全展示的剩余正文。
 * 从第一个标记起整段截断——标记后面通常全是工具调用体（参数值对用户无意义），
 * 且截断策略在「标记不闭合/写坏」时依然安全；标记前的正常正文保留。
 */
export function stripDsml(text: string): string {
  const m = DSML_MARK_RE.exec(text);
  if (!m) return text;
  return text.slice(0, m.index).trimEnd();
}

/**
 * 从泄漏的 DSML 标记里抢救出模型本想发起的工具调用。
 * 宽松解析（标记可能走样/不闭合）：逐个找 `invoke name="X"` 块，块内收集
 * `parameter name="Y" ...>值<` 键值对；解析不出任何调用时返回空数组（调用方降级）。
 */
export function salvageDsmlToolCalls(text: string): LlmToolCall[] {
  const calls: LlmToolCall[] = [];
  // invoke 块：从 invoke 标记到下一个 invoke 标记 / 文本末尾
  const invokeRe = /<[｜|]{1,2}DSML[｜|]{1,2}invoke\s+name="([^"]+)"\s*>/g;
  const starts: Array<{ name: string; bodyStart: number }> = [];
  let im: RegExpExecArray | null;
  while ((im = invokeRe.exec(text)) !== null) {
    starts.push({ name: im[1], bodyStart: im.index + im[0].length });
  }
  starts.forEach((s, i) => {
    const bodyEnd = i + 1 < starts.length
      ? text.lastIndexOf('<', starts[i + 1].bodyStart - 1)
      : text.length;
    const body = text.slice(s.bodyStart, bodyEnd < s.bodyStart ? text.length : bodyEnd);
    // parameter 块：`parameter name="Y" ...>值` 直到下一个 DSML 标记
    const paramRe = /<[｜|]{1,2}DSML[｜|]{1,2}parameter\s+name="([^"]+)"[^>]*>([^<]*)/g;
    const args: Record<string, string> = {};
    let pm: RegExpExecArray | null;
    while ((pm = paramRe.exec(body)) !== null) {
      // 值可能被模型加了引号包裹（如 `"week 1" brainSHIFT`——只剥两端成对引号）
      let v = pm[2].trim();
      if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
      args[pm[1]] = v;
    }
    if (Object.keys(args).length > 0 || s.name) {
      calls.push({
        id: `dsml-salvaged-${i + 1}`,
        type: 'function',
        function: { name: s.name, arguments: JSON.stringify(args) },
      });
    }
  });
  return calls;
}

/**
 * 流式 DSML 过滤器：包在 onDelta 外侧。
 * push(token) 返回本次可安全吐给 UI 的文本（可能为空串）；一旦确认标记出现，
 * 之后所有内容进入截留区。finalize() 冲出尾部暂扣的安全文本并交出截留的原始标记
 * （供 salvage）。
 */
export class DsmlStreamFilter {
  private pending = '';
  private suppressing = false;
  private suppressedText = '';

  push(token: string): string {
    if (this.suppressing) {
      this.suppressedText += token;
      return '';
    }
    this.pending += token;
    const m = DSML_MARK_RE.exec(this.pending);
    if (m) {
      const safe = this.pending.slice(0, m.index).trimEnd();
      this.suppressing = true;
      this.suppressedText = this.pending.slice(m.index);
      this.pending = '';
      return safe;
    }
    // 未见标记：吐出暂扣窗口之前的部分，窗口内留待下个 token 拼接后再判
    if (this.pending.length <= HOLDBACK_CHARS) return '';
    const emit = this.pending.slice(0, this.pending.length - HOLDBACK_CHARS);
    this.pending = this.pending.slice(this.pending.length - HOLDBACK_CHARS);
    return emit;
  }

  /** 流结束：返回尾部安全文本与截留的标记原文（无泄漏时 suppressed 为空串） */
  finalize(): { safeTail: string; suppressed: string } {
    if (this.suppressing) return { safeTail: '', suppressed: this.suppressedText };
    const tail = this.pending;
    this.pending = '';
    return { safeTail: tail, suppressed: '' };
  }

  get isSuppressing(): boolean {
    return this.suppressing;
  }
}
