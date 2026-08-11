import { defaultSchema } from 'rehype-sanitize';
import {
  citationMarkerRegExp,
  evidenceMarkerRegExp,
  citationKey,
  type AIChatMessage,
  type Citation,
  type ResearchScope,
} from '@/services/aiChatService';
import { v2CitationMarkerRegExp, webEvidenceMarkerRegExp } from '@/services/aiChatHistory';
import type { WebCitation } from '@/services/citationLocator';

// S5 BEV-132：追问回答提炼时，新簇落在锚点节点正下方的竖向间距
export const ANCHOR_CHILD_GAP_Y = 220;

// BEV-285 阶段5：话题切换检测阈值（bge-m3 余弦，低于此视为切换）
export const TOPIC_SHIFT_SIM = 0.5;

export function cosineSim(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

/** 取某条 AI 回答在消息流中「紧邻的前一条用户提问」内容（用于簇主题提炼的 QA 对）。无则空串。 */
export function precedingQuestion(list: AIChatMessage[], aiMessageId: string): string {
  const idx = list.findIndex(m => m.id === aiMessageId);
  if (idx <= 0) return '';
  const prev = list[idx - 1];
  return prev.role === 'user' ? prev.content : '';
}

// BEV-155/BEV-329 PR2：在默认安全白名单基础上放行引用角标 <sup data-cite="N"> 和网页引用 <sup data-cite-w="N">
export const CITATION_SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'sup'],
  attributes: {
    ...defaultSchema.attributes,
    sup: [...(defaultSchema.attributes?.sup ?? []), 'dataCite', 'dataCiteW', 'className'],
  },
};

/**
 * BEV-155/BEV-304/BEV-322/BEV-329 PR2：把回答正文里的引用角标转成可点 <sup>。
 * 支持四种标记形式：
 *   1. [段落 N："片段"] - 传统路径（[段落 N] 的 N 与 quote 组合映射）
 *   2. [E N] - E 编号路径（BEV-322，evidenceId 映射）
 *   3. [W N] - W 编号路径（BEV-329 PR2，网页引用映射）
 *   4. [C N] - Agent V2 路径（BEV-366，书/网页统一编号：N 先按 Citation.no 匹配书内，再按 WebCitation.id 匹配网页）
 * 角标上显示 no（传统）或 E id（E 路径）或 W N（W 路径）；data-cite/data-cite-w 保留映射值供点击查回引用。
 * - 有 citations/webCitations 时：仅可信的进映射；invalid/unverified 的标记被删除。
 * - 无 citations 时：删掉所有引用形状的残留方括号，防止裸露格式。
 */
export function injectCitationMarkers(body: string, citations: Citation[] | undefined, webCitations: WebCitation[] | undefined = undefined): string {
  if ((!citations || citations.length === 0) && (!webCitations || webCitations.length === 0)) {
    // 无 citations 也无 webCitations：删掉所有引用形状的残留方括号（残缺/无效的），防止裸显
    return body
      .replace(citationMarkerRegExp(), '')
      .replace(/\[段落[^\]]*\]/g, '')
      .replace(evidenceMarkerRegExp(), '')
      .replace(/\[\s*E[^\]]*\]/g, '')
      .replace(webEvidenceMarkerRegExp(), '')
      .replace(/\[\s*W[^\]]*\]/g, '')
      .replace(v2CitationMarkerRegExp(), '');
  }

  // 仅可信和段落级引用进映射表
  const trustableByKey = new Map(
    (citations || [])
      .filter(c => c.trust === 'trusted' || c.trust === 'paragraph')
      .map(c => [citationKey(c.chunkIndex, c.quote), c])
  );

  // E 编号映射（evidenceId 存在则来自 E 路径）
  const trustableByEid = new Map(
    (citations || [])
      .filter(c => c.trust === 'trusted' || c.trust === 'paragraph')
      .filter(c => c.evidenceId !== undefined)
      .map(c => [c.evidenceId, c])
  );

  // W 编号映射（网页引用）
  const trustableByWid = new Map(
    (webCitations || [])
      .map(w => [w.id, w])
  );

  // 处理 [段落 N] 标记
  let out = body.replace(citationMarkerRegExp(), (_full, nStr: string, quote: string | undefined) => {
    const cite = trustableByKey.get(citationKey(parseInt(nStr, 10), quote ?? ''));
    return cite ? `<sup data-cite="${cite.no}">${cite.no}</sup>` : '';
  });

  // 处理 [E N] 标记
  out = out.replace(evidenceMarkerRegExp(), (_full, eStr: string) => {
    const eId = parseInt(eStr, 10);
    const cite = trustableByEid.get(eId);
    return cite ? `<sup data-cite="${cite.no}">E${eId}</sup>` : '';
  });

  // 处理 [W N] 标记（网页引用，显示文本为 W N）
  out = out.replace(webEvidenceMarkerRegExp(), (_full, wStr: string) => {
    const wId = parseInt(wStr, 10);
    const web = trustableByWid.get(wId);
    return web ? `<sup data-cite-w="${wId}">W${wId}</sup>` : '';
  });

  // 处理 [C N] 标记（Agent V2 统一编号：书内按 no，网页按 id，显示文本都是纯数字 N）
  const trustableByNo = new Map(
    (citations || [])
      .filter(c => c.trust === 'trusted' || c.trust === 'paragraph')
      .map(c => [c.no, c])
  );
  out = out.replace(v2CitationMarkerRegExp(), (_full, nStr: string) => {
    const n = parseInt(nStr, 10);
    if (trustableByNo.has(n)) return `<sup data-cite="${n}">${n}</sup>`;
    if (trustableByWid.has(n)) return `<sup data-cite-w="${n}">${n}</sup>`;
    return '';
  });

  // 兜底：清除任何遗留的方括号形状（[段落...] / [E...] / [W...]）
  out = out.replace(/\[段落[^\]]*\]/g, '')
    .replace(/\[\s*E[^\]]*\]/g, '')
    .replace(/\[\s*W[^\]]*\]/g, '');

  return out;
}

// ── Agent 面板重设计：情境化文案（多书主题 vs 单书阅读器，纯函数） ──────────────

/** 输入框占位：随研究范围切换口径；无 scope（ReaderPage 单书）保持旧文案零回归。 */
export function chatPlaceholder(scope?: ResearchScope): string {
  if (!scope) return '向本书提问...';
  // 空主题：还没有素材可检索，先当作普通对话（Agent 需要外部事实时会自己联网）
  if (scope.books.length === 0) return `聊聊「${scope.topicName}」...`;
  if (scope.focusBookId) {
    const focus = scope.books.find(b => b.id === scope.focusBookId);
    if (focus) return `向《${focus.title}》提问...`;
  }
  if (scope.books.length > 1) return `向本主题提问 · 默认检索全部 ${scope.books.length} 本书`;
  return '向本书提问...';
}

/** 输入框上方「当前浏览」环境 chip 的文案。都没有可展示的环境 → null（整行不渲染）。 */
export function environmentLabel(scope?: ResearchScope, book?: { title?: string }): string | null {
  if (scope) {
    if (scope.focusBookId) {
      const focus = scope.books.find(b => b.id === scope.focusBookId);
      if (focus) return `《${focus.title}》`;
    }
    return scope.topicName;
  }
  return book?.title ? `《${book.title}》` : null;
}

/**
 * 环境分隔线（B 块跨主题连续时间线）：messages[index] 是用户提问、且它的 env 与「它之前
 * 最近一条带 env 的消息」不同 → 返回新环境名，由消息流在该条之前渲一条分隔线。
 *
 * env 为空一律不出线：迁移 v68 之前的旧消息没有环境留痕（列为 NULL），拿空串去比对会在
 * 新旧交界处冒出一条假分隔线，也会把一整段旧历史切得七零八落。
 */
export function envDividerBefore(messages: AIChatMessage[], index: number): string | null {
  const msg = messages[index];
  if (!msg || msg.role !== 'user' || !msg.env) return null;
  for (let i = index - 1; i >= 0; i--) {
    const prevEnv = messages[i].env;
    if (!prevEnv) continue;
    return prevEnv === msg.env ? null : msg.env;
  }
  // 之前没有任何带 env 的消息：这是时间线上第一次有环境留痕，不算「切换」
  return null;
}

/** 面板副标题的三态：闲置 / 研究中 / 本轮已完成（由 useChatPanel 依 isLoading + 末条回答派生） */
export type ChatPhase = 'idle' | 'running' | 'done';

/** 标题栏次级文案（`研究助手 · <状态>`）。toolCount 与研究卡同源（countTimelineTools）。 */
export function panelSubtitle(phase: ChatPhase, hasMessages: boolean, toolCount = 0): string {
  if (phase === 'running') return toolCount > 0 ? `研究中 · 已检索 ${toolCount} 次` : '研究中';
  if (phase === 'done') return '研究完成';
  return hasMessages ? '连续对话' : '随时开始';
}

/** 用户消息 meta 上的时间：同一天只给时分，跨天补月日。now 可注入，便于测试。 */
export function formatMessageTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const n = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return sameDay ? hm : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

/**
 * 引用 chip 上的「证据范围」：书名去重后拼成 《A》+《B》，网页引用尾随「+ 网页」。
 * bookTitle 缺省（单书情境）回落「本书」——这里不查库，只用回答自带的归因。
 */
export function evidenceScopeLabel(citations?: Citation[], webCitations?: WebCitation[]): string | null {
  const titles: string[] = [];
  for (const c of citations ?? []) {
    const t = c.bookTitle ? `《${c.bookTitle}》` : '本书';
    if (!titles.includes(t)) titles.push(t);
  }
  const hasWeb = (webCitations ?? []).length > 0;
  if (titles.length === 0) return hasWeb ? '网页' : null;
  return hasWeb ? `${titles.join('+')} + 网页` : titles.join('+');
}

/** 输入框上方示例问题 chip 的短标签（完整句进 title 与点击后填入的内容）。 */
export function exampleChipLabel(prompt: string): string {
  return prompt.length > 12 ? `${prompt.slice(0, 12)}…` : prompt;
}

/** 示例问题（静态生成，点击填入输入框）：仅画布工作台（有 scope）提供。 */
export function buildSuggestedPrompts(scope?: ResearchScope): string[] {
  if (!scope || scope.books.length === 0) return [];
  const first = scope.books[0];
  if (scope.books.length > 1) {
    return [
      `这 ${scope.books.length} 本书对「${scope.topicName}」的观点有什么分歧？`,
      `用一张卡总结「${scope.topicName}」目前最重要的结论`,
      `《${first.title}》的核心论点是什么？`,
    ];
  }
  return [
    `《${first.title}》的核心论点是什么？`,
    '作者用什么证据支撑核心结论？',
    '这本书的方法有什么局限？',
  ];
}

/** BEV-329 PR2：安全地提取 URL 的域名，失败时返回原串截断。 */
export function safeHostname(url: string): string {
  try {
    const urlObj = new URL(url);
    return urlObj.hostname || url.slice(0, 50);
  } catch {
    return url.slice(0, 50);
  }
}

/** BEV-329 PR2：检查 URL 是否为可打开（http/https 协议）。防止 javascript:/data: 注入。 */
export function isOpenableUrl(url: string): boolean {
  try {
    const urlObj = new URL(url);
    return urlObj.protocol === 'http:' || urlObj.protocol === 'https:';
  } catch {
    return false;
  }
}
