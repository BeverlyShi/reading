/**
 * aiChatService.ts — 对话链路的共享类型与引用标记解析（BEV-112/BEV-155 起源）。
 *
 * BEV-379：Agent V1 主循环（sendMessage 探测轮/研究环/作答环）已退役删除，
 * 生产链路统一走 agentV2/appEntry.sendMessageV2。本文件保留：
 *  - 对外类型（Citation / CitationCandidate / AIChatMessage / BookContext /
 *    ResearchScope / SendMessageCallbacks）——UI 与 V2 入口共用；
 *  - 引用标记解析纯函数（parseCitationMarkers / parseEvidenceMarkers /
 *    parseWebMarkers / citationKey）——历史消息角标渲染与评测判官仍在用；
 *  - aiChatStore 持久化的 re-export（loadHistory/saveMessage/clearConversation）。
 */

import { citationMarkerRegExp, evidenceMarkerRegExp, webEvidenceMarkerRegExp } from './aiChatHistory';
import type { WebCitation } from './citationLocator';

// 持久化在 aiChatStore；既有导入面经 re-export 保持不变
// （loadHistory/saveMessage/clearConversation 仍可从本模块取）。
export { loadHistory, loadHistoryBefore, saveMessage, clearConversation } from './aiChatStore';

// 评测基建（dev-only 动态挂载，生产 tree-shake、零开销、零泄漏）。
if (import.meta.env.DEV) {
  void import('./__evals__/runInvestmentCoverageEvals').then(m => m.registerInvestmentCoverageEvalRunner()).catch(() => { /* dev-only，忽略 */ });
  // BEV 评测平台指令通道：轮询平台写入的指令文件（跑评测/停止/切分支），并上报心跳。
  void import('./__evals__/evalCommandWatcher').then(m => m.registerEvalCommandWatcher()).catch(() => { /* dev-only，忽略 */ });
}

// ── 对外类型 ────────────────────────────────────────────────────────────────

/**
 * BEV-155 原文引用（方案 2：片段级归因）。
 * 一条 AI 回复里的一处引用：模型给出它依据的逐字原文片段 quote，前端在该段落的
 * 句子序列里定位到对应句子，highlightCfis 即需高亮的句子 CFI（可跨多句）。
 *
 * BEV-304 引用逐字校验门：增加 trust 分档，区分真引用、段落级（无片段）、编造/改写、无效。
 */
export interface Citation {
  /** 展示序号（按出现顺序 1..K）；同段不同片段 = 不同序号 */
  no: number;
  /** 来源段落编号（[段落 N] 的 N），用于把行内角标映射回本条引用 */
  chunkIndex: number;
  /** 模型标注里的逐字原文片段（空=未给片段，按整段兜底） */
  quote: string;
  /** 底部列表展示文本（quote 优先，缺省回退段落前缀） */
  text: string;
  /** 跳转目标 CFI（首个高亮句的范围 / 段落起点兜底）；为空则不可跳 */
  jumpCfi: string;
  /** 需高亮的句子 CFI 列表（精确匹配的句子；定位失败时为整段各句） */
  highlightCfis: string[];
  /** 二期跨书：该引用出自哪本书——跨书检索时用于点击跳回【正确】的书；单书场景可省。 */
  bookId?: string;
  /** 二期跨书：出处书名（供 UI 展示「出自《X》」）。 */
  bookTitle?: string;
  /**
   * BEV-304 引用信任等级：
   * - 'trusted'：编号有效 + 片段是原文规范化子串 → 完全可信，高亮、可跳、进引用列表
   * - 'paragraph'：编号有效 + 无片段（[段落 N]）→ 段落级，高亮整段、可跳、进列表（无逐字声称）
   * - 'unverified'：编号有效 + 片段不是子串（编造/改写）→ 未验真，从正文删除 [...]、排除列表
   * - 'invalid'：编号越界/残缺 → 无效，从正文删除 [...] 、排除列表
   */
  trust: 'trusted' | 'paragraph' | 'unverified' | 'invalid';
  /** BEV-322 S5-③：E 编号路径标记；存在则此条引用来自 [En]，角标/列表显示 E id 而非序号 */
  evidenceId?: number;
}

/** RAG 候选段落：供引用定位（quote → 句级 CFI）使用，仅在内存中流转，不入库 */
export interface CitationCandidate {
  index: number;     // 与 formatToolResult 的「段落 N」对齐
  chunkId: string;   // paragraph_chunks.id，用于按 chunk 取句子
  text: string;      // 段落全文（兜底展示）
  cfiStart: string;  // 段落起点（无句子数据时的兜底跳转/高亮）
  cfiEnd: string;    // 段落终点
  /** 二期跨书：该候选段落出自哪本书（跨书检索时用于溯源/跳转；单书可省） */
  bookId?: string;
  bookTitle?: string;
  /** BEV-321：所属章节标题（后续账本化做出处补充） */
  chapterTitle?: string;
}

/** 从回答正文里抽出的引用标记（含逐字片段），按出现顺序去重后用于定位 */
export interface CitationMarker {
  chunkIndex: number;
  quote: string;     // 可能为空（模型未给片段 → 兜底整段）
}

export interface AIChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  /** BEV-155：仅 assistant 消息可能有；基于原文的回答携带引用来源 */
  citations?: Citation[];
  /** BEV-329 PR2：网页引用（不持久化，当轮有效） */
  webCitations?: WebCitation[];
  /** 发送时的浏览环境（持久化；迁移 v68 之前的旧消息为空，不冒环境分隔线） */
  env?: string;
  /**
   * 本轮随消息带上的附件（仅 user，不落库、当轮有效）。说明块本身写在 content 里，
   * 翻历史时由 splitAttachmentBlock 拆回来渲 chip；这里是当轮的结构化原件（带体积）。
   */
  attachments?: { id: string; name: string; path: string; size?: number }[];
  /**
   * 本轮导入落地的书（仅 assistant，不落库、当轮有效）：回答下方渲成可点开的书卡片。
   */
  importedBooks?: import('./agentV2/protocol').ImportedBookCard[];
  /**
   * 本轮 Agent 对大纲的变更（仅 assistant）：回答下方渲成变更摘要结果卡。
   * 与 importedBooks 同口径随消息落库——写操作必须留痕，撤销/确认入口也得跨会话找得回来。
   */
  outlineChange?: import('./agentV2/protocol').OutlineChangeCard;
}

/**
 * 研究范围（工作区情境）：让对话 Agent 知道自己身处哪个主题、主题下有哪些书、
 * 用户此刻正打开哪本——解决「多书主题只认第一本 / 无情境感知」。
 * 一期检索仍锁定单本书（= BookContext.bookId 锚点书），scope 只喂给 prompt 做情境感知；
 * 跨书检索留二期。缺省（单书镜头/项目未就位）不传，走单书旧行为。
 */
export interface ResearchScope {
  /** 当前研究主题名（散书兜底为书名） */
  topicName: string;
  /** BEV-368：所属研究项目 id——会话键（conversationKeyFor）派生的唯一事实来源 */
  projectId: string;
  /** 主题下全部成员书 */
  books: { id: string; title: string; author: string }[];
  /** 用户此刻打开在读的书 id；null = 纯画布、未打开任何书 */
  focusBookId: string | null;
}

export interface BookContext {
  bookId: string;
  title: string;
  author: string;
  currentChapter: string;
  /** 研究范围（多书主题情境）。缺省 = 单书旧行为，prompt 不渲染 scope 段。 */
  scope?: ResearchScope;
}

/**
 * BEV-P0-1：研究进展实时上屏。text 是已在 agentV2/appEntry.ts 翻译好的中文展示文案，
 * UI 直接渲染，不再拿 kind 二次判断文案——kind 只用于调用方需要区分场景时的兜底判断
 * （如样式差异化），当前 UI 层未用到。
 */
export interface AgentProgressEvent {
  kind: 'loop_started' | 'scope_decided' | 'turn_started' | 'tool_started' | 'tool_finished' | 'forced_closure' | 'answer_pending' | 'books_imported' | 'outline_changed';
  text: string;
  /**
   * 这次工具调用属于哪一类（仅 tool_started / tool_finished）。过程卡据此选措辞——
   * 检索类说「检索证据 · N 次」，导入类说「导入内容 · N 项」，大纲类说「整理大纲 · N 次」。
   * 刻意给语义类别而不是工具名：UI 不该认识 agent 的工具名，加一件工具也不必改面板。
   */
  toolKind?: 'retrieval' | 'import' | 'outline';
  /**
   * 对话内导入落地的书（仅 kind='books_imported'）：面板据此在该轮回答下渲书卡片，
   * 点开阅读器与画布。结构化透传，不从 text 反解。
   */
  books?: import('./agentV2/protocol').ImportedBookCard[];
  /** 本次导入处理过的条目总数（仅 kind='books_imported'），含失败 / 转后台 / 重复 */
  processed?: number;
  /**
   * 本次大纲变更的结果卡载荷（仅 kind='outline_changed'）：面板据此在该轮回答下渲变更摘要卡。
   * 同 books 的口径——结构化透传，不从 text 反解。
   */
  outlineChange?: import('./agentV2/protocol').OutlineChangeCard;
}

export interface SendMessageCallbacks {
  onToolCall: () => void;
  onToken: (token: string) => void;
  onDone: (fullContent: string) => void;
  onError: (err: Error) => void;
  /**
   * BEV-366：Agent V2 交付结构化引用（书内 Citation + 网页 WebCitation），在 onDone 前触发。
   * V2 的引用由代码从证据账本直译（编号与正文 [C n] 对齐），不走 V1 的标记解析/定位链路。
   */
  onCitations?: (citations: Citation[], webCitations: import('./citationLocator').WebCitation[]) => void;
  /**
   * BEV-P0-1：研究进展实时上屏（agentV2/appEntry.ts 的 uiSink 转发 research_* 事件的翻译结果）。
   * transient，不落库——只是给用户「研究没卡死」的即时反馈。
   */
  onProgress?: (event: AgentProgressEvent) => void;
}

// BEV-155 引用标记正则已随「历史清洗」搬到 aiChatHistory.ts（单一事实源：历史剥离与
// 正文解析必须认同一形态）；re-export 保持既有导入面（ChatPanel/测试仍从本模块取）。
// BEV-322：E 编号标记正则同样 re-export
export { citationMarkerRegExp, evidenceMarkerRegExp } from './aiChatHistory';

/** BEV-155：(段落编号, 片段) 的归一化键，用于把行内角标映射回具体引用。 */
export function citationKey(chunkIndex: number, quote: string): string {
  return `${chunkIndex} ${quote.trim().replace(/\s+/g, ' ').toLowerCase()}`;
}

/**
 * BEV-155：从回答正文里抽取引用标记（含逐字片段），按出现顺序、以 (段落,片段) 去重。
 * 编号是否有效（越界/幻觉）留到 resolveCitations 据候选过滤。
 */
export function parseCitationMarkers(content: string): CitationMarker[] {
  if (!content) return [];
  const seen = new Set<string>();
  const result: CitationMarker[] = [];
  const re = citationMarkerRegExp();
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const chunkIndex = parseInt(m[1], 10);
    const quote = (m[2] ?? '').trim();
    const key = citationKey(chunkIndex, quote);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ chunkIndex, quote });
  }
  return result;
}

/**
 * BEV-322 S5-③：从回答正文里抽取 E 编号标记，按出现顺序去重返回。
 * E 编号是账本派生的全局唯一编号；片段和出处在账本 EvidenceEntry 里，此处不需。
 */
export function parseEvidenceMarkers(content: string): number[] {
  if (!content) return [];
  const seen = new Set<number>();
  const result: number[] = [];
  const re = evidenceMarkerRegExp();
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const eId = parseInt(m[1], 10);
    if (seen.has(eId)) continue;
    seen.add(eId);
    result.push(eId);
  }
  return result;
}

/** BEV-329 PR2：从回答正文提取 [W n] 标记（网页证据编号），去重按出现顺序。 */
export function parseWebMarkers(content: string): number[] {
  if (!content) return [];
  const seen = new Set<number>();
  const result: number[] = [];
  const re = webEvidenceMarkerRegExp();
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const wId = parseInt(m[1], 10);
    if (seen.has(wId)) continue;
    seen.add(wId);
    result.push(wId);
  }
  return result;
}

// SQLite 持久化（loadHistory / saveMessage / clearConversation）已搬到 aiChatStore.ts（见上方 re-export）。
// Agent 主循环（V1 sendMessage）已退役删除（BEV-379）；生产入口见 agentV2/appEntry.sendMessageV2。
