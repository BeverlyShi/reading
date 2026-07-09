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
 * 拦截逻辑：wouldIntercept = claimsBookBacking && !hasCitationMarkers && !searchedThisTurn
 * （结构检测为主：真正危险的是「没查还声称书背书」）
 */

/**
 * 话术检测：匹配声称「书背书」的关键表达。
 * 包括：根据《…》、出自《…》、来自《…》、《…》(中)?(提到|指出|…)、书中(提到|…)、原文、一书中
 * 注意「书中未涉及」不会被误伤（动词不匹配）。
 */
export const BOOK_CLAIM_REGEXP = /根据《|出自《|来自《|《[^》]+》\s*(?:中)?(?:提到|指出|写道|认为|强调|说|讲)|书中(?:提到|指出|写道|说|认为|强调)|原文|一书中/g;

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

  // 拦截条件：声称书背书 && 无引用标记 && 本轮未检索
  const wouldIntercept = claimsBookBacking && !hasCitationMarkers && !searchedThisTurn;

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

/** BEV-313 D3：守门打回的系统反馈文案常量 */
export const GATE_BOUNCE_FEEDBACK = `【系统提示】你上一轮没有检索任何原文就声称了书中内容。现在必须调用 search_book_content 检索查证后重新回答；若检索不到，如实说明没查到。`;
