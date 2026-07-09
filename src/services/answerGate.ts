/**
 * answerGate.ts — 回答守门模块（BEV-324 S6-③）
 *
 * 结构判据替代话术正则：不看模型说什么话，看结构上有没有背书。
 * 判据：① E 编号背书（账本复用）② 〔检索判断〕四类声明 ③ 本轮检索 ④ 编造编号
 *
 * 拦截：invalidEIds.length>0（编造编号）|| (无E标记 && 无judgment && !searchedThisTurn)
 * 放行：searchedThisTurn || validEIds.length>0 || (无E标记 && hasJudgment)
 */

import { evidenceMarkerRegExp } from './aiChatHistory';

export interface GateSignals {
  /** 若守门开启，本条会被拦截 */
  wouldIntercept: boolean;
  /** 内容中出现且存在于账本的 E 编号 */
  validEIds: number[];
  /** 内容中出现但账本查无的 E 编号（编造） */
  invalidEIds: number[];
  /** 是否带〔检索判断〕声明 */
  hasJudgment: boolean;
  /** 本轮发生过检索 */
  searchedThisTurn: boolean;
}

/**
 * 检测回答的守门信号（纯函数，无副作用）。
 * 结构性检测：有背书才放行，编造号即拦。
 *
 * @param content 最终回答正文
 * @param ledgerEvidenceIds 账本中已存在的 E 编号集合（从 ledger.evidence 提取）
 * @param hasJudgment 是否包含〔检索判断〕声明
 * @param searchedThisTurn 本轮是否发生过检索
 * @returns GateSignals 信号集合
 */
export function detectGateSignals(
  content: string,
  ledgerEvidenceIds: Set<number>,
  hasJudgment: boolean,
  searchedThisTurn: boolean,
): GateSignals {
  // 从内容提取 [E n] 标记（单一事实源正则，与渲染层同形态——含内部空白变体），去重
  const eIdSet = new Set<number>();
  const re = evidenceMarkerRegExp();
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    eIdSet.add(parseInt(m[1], 10));
  }

  // 分类：有效 vs 无效
  const validEIds: number[] = [];
  const invalidEIds: number[] = [];
  for (const eid of Array.from(eIdSet).sort((a, b) => a - b)) {
    if (ledgerEvidenceIds.has(eid)) {
      validEIds.push(eid);
    } else {
      invalidEIds.push(eid);
    }
  }

  // 拦截判据
  let wouldIntercept = false;
  if (invalidEIds.length > 0) {
    // 有编造编号，必拦
    wouldIntercept = true;
  } else if (validEIds.length === 0 && !hasJudgment && !searchedThisTurn) {
    // 无 E 标记、无 judgment、无检索，拦（裸答）
    wouldIntercept = true;
  }
  // 其余放行

  return {
    wouldIntercept,
    validEIds,
    invalidEIds,
    hasJudgment,
    searchedThisTurn,
  };
}

/**
 * BEV-324 S6-③：守门打回反馈——说明拦截原因与重答要求。
 * BEV-318 原实现：复述用户当前问题原文（200 字截断），锚定重答目标。
 */
export function buildGateBounceFeedback(question: string): string {
  const q = question.length > 200 ? `${question.slice(0, 200)}……` : question;
  return `【系统提示】你上一轮的回答既没有本轮检索、也没有用 [E编号] 引用已核实的证据、也没有声明属于可直答类别。用户当前的问题是：「${q}」。现在必须调用 search_books 检索查证后重新回答**这个**问题；若检索不到，如实说明没查到。重新回答时直接给出经过检索核实的答案，不要提及、评价或对比你上一稿的内容（用户没有看到过它），也不要回答更早轮次的问题。`;
}

/**
 * BEV-313 D4：流完轻量清理——三个纯函数，返回 { cleaned: string; removedCount: number }
 */

/**
 * 伪引号删壳：删除「书中原文提到『...』」类带声称词的假引用（白名单内文字保留）。
 * 正则模式：(书中|原文|原书)[^「『]{0,8}[:：]?\s*([「『])([^」』]{8,})([」』])
 * 引号内 ≥8 字才处理，<8 字短引用词不动（避免误伤）。
 * @param content 待清理正文
 * @param whitelist 白名单（来自 ledger.evidence + sources 原文文本 + 用户提问原文）
 * @returns { cleaned: 清理后文本, removedCount: 删除的壳数 }
 */
export function stripUnverifiedQuotes(
  content: string,
  whitelist: string[] = [],
): { cleaned: string; removedCount: number } {
  // 匹配 (书中|原文|原书|書中) 或 (根据|出自|来自)《...》 这样的声称词前缀，后接引号的模式
  // 使用非捕获组 (?:...) 来避免改变捕获组编号
  // 评审修复：《…》系声称词与引号之间允许 ≤3 个中文标点/空白（「根据《某书》，『引文』」逃逸案）
  const pattern = /(?:(?:书中|原文|原书|書中)[^「『]{0,8}[:：]?\s*|(?:根据|出自|来自)《[^》]+》[，。；：、\s]{0,3})([「『])([^「『」』]{8,})([」』])/g;
  let removedCount = 0;

  let cleaned = content.replace(pattern, (_match, _openQuote, quotedText, _closeQuote) => {
    // 检查 quotedText 是否在白名单中
    const isInWhitelist = whitelist.some(item => item.includes(quotedText));

    if (isInWhitelist) {
      // 白名单内，保留原样
      return _match;
    } else {
      // 不在白名单，删壳：去掉声称词和引号，只留引号内文字
      removedCount++;
      return quotedText;
    }
  });

  // BEV-313 D4b：缝合处理——删壳后折叠因删除引号壳产生的重复助词/标点
  // 规则：的的→的、，，→，、。。→。、：：→：、、、→、
  cleaned = cleaned.replace(/的{2,}/g, '的');
  cleaned = cleaned.replace(/，{2,}/g, '，');
  cleaned = cleaned.replace(/。{2,}/g, '。');
  cleaned = cleaned.replace(/：{2,}/g, '：');
  cleaned = cleaned.replace(/、{2,}/g, '、');
  // 去掉替换处多余空格（评审修复：只折叠行内空格/制表符，不许吞换行——
  // \s+ 会把整个答案的 Markdown 换行压成一行，表格/列表全毁）
  cleaned = cleaned.replace(/[ \t]{2,}/g, ' ').trim();

  return { cleaned, removedCount };
}

/**
 * 空壳清理：删除「（出自 ）」「（来自 ）」等空括号壳（内容为空或只剩标点）。
 * @param content 待清理正文
 * @returns { cleaned: 清理后文本, removedCount: 删除的壳数 }
 */
export function stripEmptySourceShells(content: string): { cleaned: string; removedCount: number } {
  // 全角括号「（」和「）」，匹配「（出自 ）」「（来自 ）」等空壳
  // 内容为空或仅含空白/标点时删除
  const pattern = /（\s*(?:出自|来自)\s*[^）]{0,2}\s*）/g;
  let removedCount = 0;

  const cleaned = content.replace(pattern, () => {
    removedCount++;
    return '';
  });

  return { cleaned, removedCount };
}

/**
 * 截断标记泄漏过滤：删除「〔...已省略...〕」类截断标记及紧邻的省略号残留。
 * 不改 aiChatHistory.ts 的 TRUNCATION_SUFFIX（历史里的 grounding 提醒仍有用），
 * 只在答案出口过滤模型照抄。
 * @param content 待清理正文
 * @returns { cleaned: 清理后文本, removedCount: 删除的标记数 }
 */
export function stripTruncationLeak(content: string): { cleaned: string; removedCount: number } {
  // 匹配 〔...内容{0,60}...〕，内容中包含「已省略」或「请重新检索」关键词
  const pattern = /〔[^〕]{0,60}(?:已省略|请重新检索)[^〕]{0,60}〕/g;
  let removedCount = 0;

  const cleaned = content.replace(pattern, () => {
    removedCount++;
    return '';
  });

  return { cleaned, removedCount };
}
