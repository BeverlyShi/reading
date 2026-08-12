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

import type { CitationQuote, Evidence, ResearchOutput } from '../protocol';
import type { Parser } from '../research/parse';
import { CITATION_ALIAS_PREFIX } from './limits';

/**
 * BEV-378 P0：解析 compose / repair 输出里的 citationQuotes（两处形状完全相同，收成一份）。
 *
 * 缺省与空数组都返回 undefined 而非报错——「没给引文依据」本身不是 JSON 形状错误，在这层
 * 解析器里抛错只会触发一次无意义的格式重试（模型 JSON 本身是合法的，重试大概率原样再来一遍）。
 * 调用方是否把「缺省」当作可放行还留给各自决定：repairServiceV2 仍原样交给作答闸门判
 * quote_missing；composeServiceV2 在 parseComposeOutput 里另加了一层跨字段一致性校验
 * （assertCitationConsistency）——正文有引用标记时 citationQuotes 缺省会被视为空集直接判
 * 不一致触发重试，不再放行到 Gate（quote_missing 会消耗后续方案里仅剩一次的修复额度，在
 * Compose 自身重试内拦下更便宜）。
 */
export function parseCitationQuotes(parser: Parser, raw: unknown, field: string): CitationQuote[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) parser.fail(`${field} must be an array`);
  const quotes = (raw as unknown[]).map((entry, index) => {
    const item = parser.record(entry, `${field}[${index}]`);
    return {
      alias: parser.str(item.alias, `${field}[${index}].alias`),
      quote: parser.str(item.quote, `${field}[${index}].quote`),
    };
  });
  return quotes.length > 0 ? quotes : undefined;
}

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

/**
 * P0-3：把 citationQuotes 过滤到正文实际引用过的别名——多出来的条目（quoteVerification.ts
 * 的 quote_orphan）直接丢弃。供 answer/answerGate.ts 在「正文已有合法引用、只是引文清单
 * 多出未引条目」的形状下代码自动修正，不必为此消耗一次 LLM Repair 额度。
 *
 * 不区分"别名是否合法"——调用方只在 validateAndPromoteCitations 判定 quote_orphan 是
 * 唯一问题（别名校验早已全过）时才会用到本函数，此时正文里出现的别名与"合法别名"重合。
 */
export function filterCitationQuotesToDraft(
  answerDraft: string,
  citationQuotes: CitationQuote[] | undefined,
): CitationQuote[] | undefined {
  if (!citationQuotes || citationQuotes.length === 0) return citationQuotes;
  const cited = new Set(parseCitationMarkers(answerDraft).flatMap(marker => marker.aliases));
  const filtered = citationQuotes.filter(entry => cited.has(entry.alias));
  return filtered.length > 0 ? filtered : undefined;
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

// ── BEV-368 事故修复：引用标记归一化 + 疑似标记探测 ─────────────────────────
//
// 线上事故：模型写了引用但用了 [cite:src_1]（单方括号），MARKER_RE 只认 [[cite:src_N]]，
// 判 no_citations，repair 回喂又说不清是括号问题，模型原样重发再死。归一化把「模型明显
// 想引用、只是括号/空格/全角写错了」的几种常见变体在解析之前改写成标准形，解析器不用
// 再猜；改不动的（如漏写冒号、裸括号不成对）留给 findSuspectedMalformedCitations 给出
// 带原文片段的具体提示，交 repair 模型自己去修。

// 关键字段：除 cite 外还收 C —— 模型会把历史正文里已晋升的角标形态 [C n] 和工具结果里的
// src_N 杂交成 [C:src_5]，四道关卡的正则原先只认字面 cite，全部放行导致裸显。C 后的冒号可省
// （[C src_5] 同样是杂交产物）；cite 保持必须带冒号的原口径，漏冒号仍交疑似检测报给 repair。
// 后面强制紧跟 src_\d+，所以 [Chapter 3] 这类正常文本不会被误伤。
const CITE_KEY = String.raw`(?:cite\s*[:：]|C\s*[:：]?)`;

/** 单方括号 [cite:src_N] → 标准形（排除已是 [[cite:src_N]] 内层的同名子串，见下方 lookaround） */
const SINGLE_BRACKET_CITE_RE = new RegExp(String.raw`(?<!\[)\[\s*${CITE_KEY}\s*(src_\d+)\s*\](?!\])`, 'g');
/** 双方括号内多余空白 / 全角冒号 → 标准形（已是标准形时原样替换，幂等） */
const DOUBLE_BRACKET_CITE_RE = new RegExp(String.raw`\[\[\s*${CITE_KEY}\s*(src_\d+)\s*\]\]`, 'g');
/** 全角双括号 → 标准形 */
const FULLWIDTH_DOUBLE_BRACKET_CITE_RE = new RegExp(String.raw`【【\s*${CITE_KEY}\s*(src_\d+)\s*】】`, 'g');
/** 全角单括号 → 标准形（排除已是 【【...】】 内层的同名子串） */
const FULLWIDTH_SINGLE_BRACKET_CITE_RE = new RegExp(String.raw`(?<!【)【\s*${CITE_KEY}\s*(src_\d+)\s*】(?!】)`, 'g');
/** 裸别名及逗号列表；首项必须带 src_ 前缀，后续项允许模型省略前缀 */
const BARE_CITATION_ALIAS_LIST_RE = /\bsrc_\d+(?:\s*,\s*(?:src_)?\d+)*\b/g;
const URL_SCHEME_RE = /[a-z][a-z\d+.-]*:\/\//i;

function normalizeBareCitationAliases(text: string): string {
  const markers = parseCitationMarkers(text);
  BARE_CITATION_ALIAS_LIST_RE.lastIndex = 0;
  return text.replace(BARE_CITATION_ALIAS_LIST_RE, (raw, offset: number) => {
    const end = offset + raw.length;
    if (markers.some(marker => offset >= marker.start && end <= marker.end)) return raw;

    // 不抢修复链路已识别的 cite/C 残缺形。
    const before = text.slice(Math.max(0, offset - 16), offset);
    if (/(?:cite|C)\s*[:：]?\s*$/i.test(before)) return raw;

    // URL 的 path/query/fragment 都在同一非空白 token 内；只看相邻斜杠会漏掉 ?id=src_9。
    const tokenStart = text.slice(0, offset).search(/\S*$/);
    const tokenEndOffset = text.slice(end).search(/\s/);
    const tokenEnd = tokenEndOffset === -1 ? text.length : end + tokenEndOffset;
    if (URL_SCHEME_RE.test(text.slice(tokenStart, tokenEnd))) return raw;

    const aliases = raw.split(',').map((part, index) => {
      const trimmed = part.trim();
      return index === 0 || trimmed.startsWith('src_') ? trimmed : `src_${trimmed}`;
    });
    return `[[cite:${aliases.join(',')}]]`;
  });
}

/**
 * 把常见的括号/空格变体与裸 src_N 别名改写为标准 [[cite:src_N]]。已是标准形的
 * 不动；普通方括号文本、数字与 URL 不会被误伤。
 *
 * 这是解析路径最上游的归一化——调用方（answerActorsV2.ts submissionFrom）在 gate/review/
 * repair/finalize 每次重建 submission 时都跑一次，归一化结果即是后续晋升、Evidence 写入、
 * 终稿渲染实际消费的文本，不是只在校验时临时用一次。
 */
export function normalizeCitationMarkers(text: string): string {
  let result = text;
  result = result.replace(FULLWIDTH_DOUBLE_BRACKET_CITE_RE, '[[cite:$1]]');
  result = result.replace(FULLWIDTH_SINGLE_BRACKET_CITE_RE, '[[cite:$1]]');
  result = result.replace(DOUBLE_BRACKET_CITE_RE, '[[cite:$1]]');
  result = result.replace(SINGLE_BRACKET_CITE_RE, '[[cite:$1]]');
  return normalizeBareCitationAliases(result);
}

export interface SuspectedMalformedCitation {
  /** 检测到的原文片段（trim 后） */
  raw: string;
  /** 片段里解析出的 src_N，用于拼"正确格式应为 [[cite:src_N]]"提示 */
  alias: string;
}

/** 任意括号（含不匹配）或无括号包裹的 cite|C(:|：)?src_N，宽口径信号，配合排除规则防误报 */
const SUSPECTED_CITATION_RE = /([[({【])?\s*(?:cite|C)\s*[:：]?\s*(src_\d+)\s*([\]})】])?/g;

/**
 * normalizeCitationMarkers 处理不了的残留"疑似引用"（漏冒号、括号不成对、裸文本等），
 * 用于给 Repair 一条能定位到原文片段的具体提示（BEV-368 E2）。跳过：已被
 * parseCitationMarkers 识别为合法标记的区间；紧邻同类括号的位置（那是双括号标记的
 * 第二个括号，已由 findMalformedMarkerPositions 的 'malformed' 覆盖，不重复上报）。
 */
export function findSuspectedMalformedCitations(
  body: string,
  markers: CitationMarker[],
): SuspectedMalformedCitation[] {
  const found: SuspectedMalformedCitation[] = [];
  SUSPECTED_CITATION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SUSPECTED_CITATION_RE.exec(body))) {
    const start = match.index;
    const end = start + match[0].length;
    if (markers.some(marker => start < marker.end && end > marker.start)) continue;
    const openBracket = match[1];
    if (openBracket && body[start - 1] === openBracket) continue;
    const closeBracket = match[3];
    if (closeBracket && body[end] === closeBracket) continue;
    found.push({ raw: match[0].trim(), alias: match[2] });
  }
  return found;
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
