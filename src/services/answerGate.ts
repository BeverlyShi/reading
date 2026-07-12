/**
 * answerGate.ts — 回答守门模块（BEV-324 S6-③）
 *
 * 结构判据替代话术正则：不看模型说什么话，看结构上有没有背书。
 * 判据：① E 编号背书（账本复用）② 〔检索判断〕四类声明 ③ 本轮检索 ④ 编造编号
 *
 * 拦截：invalidEIds.length>0（编造编号）|| (无E标记 && 无judgment && !searchedThisTurn)
 * 放行：searchedThisTurn || validEIds.length>0 || (无E标记 && hasJudgment)
 */

import { evidenceMarkerRegExp, webEvidenceMarkerRegExp } from './aiChatHistory';

export interface GateSignals {
  /** 若守门开启，本条会被拦截 */
  wouldIntercept: boolean;
  /** 内容中出现且存在于账本的 E 编号 */
  validEIds: number[];
  /** 内容中出现但账本查无的 E 编号（编造） */
  invalidEIds: number[];
  /** BEV-329：内容中出现且存在于账本的 W 编号 */
  validWIds?: number[];
  /** BEV-329：内容中出现但账本查无的 W 编号（编造） */
  invalidWIds?: number[];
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
 * @param ledgerWebEvidenceIds BEV-329：账本中已存在的 W 编号集合
 * @returns GateSignals 信号集合
 */
export function detectGateSignals(
  content: string,
  ledgerEvidenceIds: Set<number>,
  hasJudgment: boolean,
  searchedThisTurn: boolean,
  ledgerWebEvidenceIds?: Set<number>,
): GateSignals {
  // 从内容提取 [E n] 标记（单一事实源正则，与渲染层同形态——含内部空白变体），去重
  const eIdSet = new Set<number>();
  const re = evidenceMarkerRegExp();
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    eIdSet.add(parseInt(m[1], 10));
  }

  // BEV-329：从内容提取 [W n] 标记
  const wIdSet = new Set<number>();
  const reW = webEvidenceMarkerRegExp();
  while ((m = reW.exec(content)) !== null) {
    wIdSet.add(parseInt(m[1], 10));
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

  const validWIds: number[] = [];
  const invalidWIds: number[] = [];
  if (ledgerWebEvidenceIds) {
    for (const wid of Array.from(wIdSet).sort((a, b) => a - b)) {
      if (ledgerWebEvidenceIds.has(wid)) {
        validWIds.push(wid);
      } else {
        invalidWIds.push(wid);
      }
    }
  }

  // 拦截判据
  let wouldIntercept = false;
  if (invalidEIds.length > 0 || invalidWIds.length > 0) {
    // 有编造编号（E 或 W），必拦
    wouldIntercept = true;
  } else if (validEIds.length === 0 && validWIds.length === 0 && !hasJudgment && !searchedThisTurn) {
    // 无 E/W 标记、无 judgment、无检索，拦（裸答）；注意：有 W 无 E 不算裸答（BEV-329）
    wouldIntercept = true;
  }
  // 其余放行

  return {
    wouldIntercept,
    validEIds,
    invalidEIds,
    validWIds,
    invalidWIds,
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

