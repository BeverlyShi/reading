/**
 * answerGate.ts — 回答守门观察模块（BEV-313 D2/D3）
 *
 * 第 3 阶段的真拦截基础。本阶段仅实现纯函数检测 + trace 落档，不拦截任何内容。
 * 目的：检测「没查还声称书背书」的编造话术，为后续标定和拦截攒真实数据。
 *
 * 检测信号（GateSignals）：
 *  - wouldIntercept：若守门开启会拦此条（本阶段只记不拦）
 *  - claimsBookBacking：正文声称书背书（话术检测）
 *  - hasCitationMarkers：正文含 [段落 N] 标记
 *  - searchedThisTurn：本轮发生过检索
 *  - researchRounds：研究轮数
 *
 * 拦截逻辑：wouldIntercept = claimsBookBacking && !searchedThisTurn
 * （结构检测为主：真正危险的是「没查还声称书背书」；任何未检索时的引用标记都必为编造）
 */

/**
 * 话术检测：匹配声称「书背书」的关键表达。
 * 包括：根据《…》、出自《…》、来自《…》、《…》(中)?(提到|指出|…)、书中(提到|…)、原文、一书中
 * 以及不带书名号的检索表达：根据(本轮)?检索(结果)?、检索结果(显示|表明)、根据(检索到的)?原文
 * 注意「书中未涉及」「提议去检索」不会被误伤（动词不匹配或语式不同）。
 * 去掉 g 标志（.test() 不需要状态，g 标志会导致 lastIndex 跨调用残留）。
 */
export const BOOK_CLAIM_REGEXP = /根据《|出自《|来自《|《[^》]+》\s*(?:中)?(?:提到|指出|写道|认为|强调|说|讲)|书中(?:提到|指出|写道|说|认为|强调)|原文|一书中|根据(?:本轮)?检索(?:结果)?|检索结果(?:显示|表明)|根据(?:检索到的)?原文/;

export interface GateSignals {
  /** 若守门开启，本条会被拦截 */
  wouldIntercept: boolean;
  /** 正文声称书背书（话术检测） */
  claimsBookBacking: boolean;
  /** 正文含 [段落 N] 标记（引用完整性） */
  hasCitationMarkers: boolean;
  /** 本轮发生过检索 */
  searchedThisTurn: boolean;
  /** 研究轮数（0=直接作答，≥1=经研究环） */
  researchRounds: number;
}

/**
 * 检测回答的守门信号（纯函数，无副作用）。
 * @param answer 最终回答正文
 * @param searchedThisTurn 本轮是否发生过检索（研究环走过）
 * @param researchRounds 研究轮数（0=直接作答）
 * @returns GateSignals 信号集合
 */
export function detectGateSignals(answer: string, searchedThisTurn: boolean, researchRounds: number): GateSignals {
  const claimsBookBacking = BOOK_CLAIM_REGEXP.test(answer);
  // 检测 [段落 N] 或 [段落 N："片段"] 或 [段落 N · 《书名》]
  const hasCitationMarkers = /\[段落\s*\d+/.test(answer);

  // 拦截条件：声称书背书 && 本轮未检索（未检索时任何标记都必为编造，不再豁免有标记的情况）
  const wouldIntercept = claimsBookBacking && !searchedThisTurn;

  return {
    wouldIntercept,
    claimsBookBacking,
    hasCitationMarkers,
    searchedThisTurn,
    researchRounds,
  };
}

/**
 * BEV-313 D3：证据摘录解析。从摘录文本中逐行解析「[段落 N]｜原文片段」格式。
 * @param extractionText 证据摘录调用的响应文本
 * @param sources 候选段落列表（用于逐字校验）
 * @returns 通过校验的摘录白名单 [{index, quote}]；无有效摘录时返回空数组
 */
export interface EvidenceQuote {
  index: number;
  quote: string;
}

export function parseEvidenceExtracts(
  extractionText: string,
  sources: Array<{ index: number; text: string }>,
): EvidenceQuote[] {
  if (!extractionText || extractionText.trim() === '无') {
    return [];
  }

  const result: EvidenceQuote[] = [];
  const lines = extractionText.split('\n').map(l => l.trim()).filter(l => l && l !== '无');

  for (const line of lines) {
    // 解析「[段落 N]｜原文片段」格式
    const match = line.match(/^\[段落\s*(\d+)\]\s*[|｜]\s*(.+)$/);
    if (!match) continue;

    const index = parseInt(match[1], 10);
    const quote = match[2];

    // 逐字校验：quote 必须是对应段落的子串
    const source = sources.find(s => s.index === index);
    if (!source) continue; // 段落不存在，丢弃

    if (!source.text.includes(quote)) {
      // 逐字校验失败（编造或改写），丢弃并可在 trace 记录
      continue;
    }

    result.push({ index, quote });
  }

  return result;
}

/**
 * BEV-318：守门打回反馈——复述用户当前问题原文，锚定重答目标。
 * 曾有模型把「重新回答」理解成重答上一轮问题，故需锚定当前问题本身。
 */
export function buildGateBounceFeedback(question: string): string {
  const q = question.length > 200 ? `${question.slice(0, 200)}……` : question;
  return `【系统提示】你上一轮没有检索任何原文就声称了书中内容。用户当前的问题是：「${q}」。现在必须调用 search_book_content 检索查证后重新回答**这个**问题；若检索不到，如实说明没查到。重新回答时直接给出经过检索核实的答案，不要提及、评价或对比你上一稿的内容（用户没有看到过它），也不要回答更早轮次的问题。`;
}

/**
 * BEV-313 D4：流完轻量清理——三个纯函数，返回 { cleaned: string; removedCount: number }
 */

/**
 * 伪引号删壳：删除「书中原文提到『...』」类带声称词的假引用（白名单内文字保留）。
 * 正则模式：(书中|原文|原书)[^「『]{0,8}[:：]?\s*([「『])([^」』]{8,})([」』])
 * 引号内 ≥8 字才处理，<8 字短引用词不动（避免误伤）。
 * @param content 待清理正文
 * @param whitelist 白名单（来自 evidenceQuotes + sources 原文文本 + 用户提问原文）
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
