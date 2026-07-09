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
