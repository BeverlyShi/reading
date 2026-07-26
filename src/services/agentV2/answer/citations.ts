/**
 * answer/citations.ts — [[cite:...]] 引用标记语法的唯一真值（BEV-364）
 *
 * 真实 Evidence ID 形如 `ev:q1:res:web:https://…`（含冒号、可能含逗号），塞进
 * `[[cite:a,b]]` 的逗号分隔语法无法可靠解析（BEV-364 决策一）。方案：组装 payload 时
 * 按 ResearchOutput.evidenceLedger 的数组顺序派发别名 ev_1…ev_n——ledger 顺序在冻结的
 * ResearchOutput 里稳定，映射可在 compose / review / repair / finalize 各处确定性重建，
 * 无需落库。模型只见别名、只输出别名，与「模型不生成任何 ID」的既有不变量同构。
 *
 * 本文件三件事：别名表构建（buildCitationAliasMap）、标记解析（parseCitationMarkers）、
 * 标记替换（replaceCitationMarkers，供 renderAnswer.ts 把别名换成正文引用）。
 * 解析出的引用真值（用了哪些证据/未知别名/语法残缺）由 resolveCitations 统一给出，
 * codeValidation.ts 与 renderAnswer.ts 都只消费这一份结果，不各自重新扫正文。
 */

import type { Evidence, ResearchOutput } from '../protocol';
import { CITATION_ALIAS_PREFIX } from './limits';

export interface CitationAliasMap {
  aliasToEvidenceId: ReadonlyMap<string, string>;
  evidenceIdToAlias: ReadonlyMap<string, string>;
}

/** 按 evidenceLedger 顺序确定性派发别名；同一份 ResearchOutput 在任何调用点重算结果一致 */
export function buildCitationAliasMap(researchOutput: ResearchOutput): CitationAliasMap {
  const aliasToEvidenceId = new Map<string, string>();
  const evidenceIdToAlias = new Map<string, string>();
  researchOutput.evidenceLedger.forEach((evidence: Evidence, index: number) => {
    const alias = `${CITATION_ALIAS_PREFIX}${index + 1}`;
    aliasToEvidenceId.set(alias, evidence.id);
    evidenceIdToAlias.set(evidence.id, alias);
  });
  return { aliasToEvidenceId, evidenceIdToAlias };
}

export interface CitationMarker {
  /** 完整标记原文，如 "[[cite:ev_1,ev_2]]" */
  raw: string;
  /** 逗号分隔并 trim 后的别名，空白项已剔除（"[[cite:]]" 得到空数组） */
  aliases: string[];
  start: number;
  end: number;
}

// 别名段禁止出现方括号：既隔开嵌套标记（"[[cite:[[x]]]]" 不会被当成一个合法标记），
// 也天然让残缺标记（缺右括号）匹配不上，落回 findMalformedMarkerPositions 里被抓到。
const MARKER_RE = /\[\[cite:([^[\]]*)\]\]/g;
/** 宽口径信号：所有「看起来像在起手打引用标记」的位置，用来反推有多少个没能闭合 */
const LOOSE_MARKER_RE = /\[\[cite:/g;

/** 解析正文中全部合法闭合的引用标记，按出现顺序 */
export function parseCitationMarkers(body: string): CitationMarker[] {
  const markers: CitationMarker[] = [];
  MARKER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MARKER_RE.exec(body))) {
    const aliases = match[1]
      .split(',')
      .map(alias => alias.trim())
      .filter(alias => alias.length > 0);
    markers.push({ raw: match[0], aliases, start: match.index, end: match.index + match[0].length });
  }
  return markers;
}

/** "[[cite:" 起手但没能被 parseCitationMarkers 识别为合法标记的位置（嵌套/缺右括号等） */
export function findMalformedMarkerPositions(body: string, markers: CitationMarker[]): number[] {
  const positions: number[] = [];
  LOOSE_MARKER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LOOSE_MARKER_RE.exec(body))) {
    const covered = markers.some(marker => match!.index >= marker.start && match!.index < marker.end);
    if (!covered) positions.push(match.index);
  }
  return positions;
}

export interface ResolvedCitations {
  /** 解析出的真实 Evidence ID，去重，按首次出现顺序（finalize 写入 FinalAnswer.evidenceIds 用） */
  usedEvidenceIds: string[];
  /** 引用了别名表之外的别名（如模型编造的 ev_99），去重，按首次出现顺序 */
  unknownAliases: string[];
  /** 语法残缺、未能闭合的 "[[cite:" 起手位置 */
  malformedMarkerPositions: number[];
  /** 合法闭合但别名段为空的标记数，如 "[[cite:]]" */
  emptyMarkerCount: number;
}

/** 引用标记解析真值：codeValidation 与 renderAnswer 的唯一依据，不各自重新扫正文 */
export function resolveCitations(body: string, aliasMap: CitationAliasMap): ResolvedCitations {
  const markers = parseCitationMarkers(body);
  const usedEvidenceIds: string[] = [];
  const seenEvidenceIds = new Set<string>();
  const unknownAliases: string[] = [];
  const seenUnknownAliases = new Set<string>();
  let emptyMarkerCount = 0;

  for (const marker of markers) {
    if (marker.aliases.length === 0) {
      emptyMarkerCount += 1;
      continue;
    }
    for (const alias of marker.aliases) {
      const evidenceId = aliasMap.aliasToEvidenceId.get(alias);
      if (evidenceId) {
        if (!seenEvidenceIds.has(evidenceId)) {
          seenEvidenceIds.add(evidenceId);
          usedEvidenceIds.push(evidenceId);
        }
      } else if (!seenUnknownAliases.has(alias)) {
        seenUnknownAliases.add(alias);
        unknownAliases.push(alias);
      }
    }
  }

  return {
    usedEvidenceIds,
    unknownAliases,
    malformedMarkerPositions: findMalformedMarkerPositions(body, markers),
    emptyMarkerCount,
  };
}

/** 把正文中每个合法标记替换为 replace(marker) 的返回值；不合法的残缺片段原样保留 */
export function replaceCitationMarkers(
  body: string,
  replace: (marker: CitationMarker) => string,
): string {
  const markers = parseCitationMarkers(body);
  if (markers.length === 0) return body;
  let result = '';
  let cursor = 0;
  for (const marker of markers) {
    result += body.slice(cursor, marker.start);
    result += replace(marker);
    cursor = marker.end;
  }
  result += body.slice(cursor);
  return result;
}
