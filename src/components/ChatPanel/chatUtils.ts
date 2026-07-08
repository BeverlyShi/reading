import { defaultSchema } from 'rehype-sanitize';
import {
  citationMarkerRegExp,
  citationKey,
  type AIChatMessage,
  type Citation,
  type ResearchScope,
} from '@/services/aiChatService';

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

// BEV-155：在默认安全白名单基础上放行引用角标 <sup data-cite="N">
export const CITATION_SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'sup'],
  attributes: {
    ...defaultSchema.attributes,
    sup: [...(defaultSchema.attributes?.sup ?? []), 'dataCite', 'className'],
  },
};

/**
 * BEV-155/BEV-304：把回答正文里的 [段落 N："片段"] 角标转成可点 <sup>。
 * - 有 citations 时：按 (段落,片段) 映射到该引用的展示序号 no；data-cite 保留 no 供点击查回引用；
 *   只有 trust='trusted'/'paragraph' 才进引用列表；映射不到的（trust='unverified'/'invalid'）→ 移除，避免残留丑文本。
 * - 无 citations 时（流式中 / 纯通用回答）：删掉所有引用形状的残留方括号，防止裸露格式。
 */
export function injectCitationMarkers(body: string, citations: Citation[] | undefined): string {
  if (!citations || citations.length === 0) {
    // 无 citations：删掉所有引用形状的残留方括号（残缺/无效的），防止裸显
    return body.replace(citationMarkerRegExp(), '').replace(/\[段落[^\]]*\]/g, '');
  }
  // 仅可信和段落级引用进映射表
  const noByKey = new Map(
    citations
      .filter(c => c.trust === 'trusted' || c.trust === 'paragraph')
      .map(c => [citationKey(c.chunkIndex, c.quote), c.no])
  );
  // 标准正则 + 宽松兜底，完全清除未验真和无效标记
  return body
    .replace(citationMarkerRegExp(), (_full, nStr: string, quote: string | undefined) => {
      const no = noByKey.get(citationKey(parseInt(nStr, 10), quote ?? ''));
      return no ? `<sup data-cite="${no}">${no}</sup>` : '';
    })
    .replace(/\[段落[^\]]*\]/g, ''); // 兜底：任何遗留的方括号形状都删掉
}

// ── Agent 面板重设计：情境化文案（多书主题 vs 单书阅读器，纯函数） ──────────────

/** 输入框占位：随研究范围切换口径；无 scope（ReaderPage 单书）保持旧文案零回归。 */
export function chatPlaceholder(scope?: ResearchScope): string {
  if (!scope) return '向本书提问...';
  if (scope.focusBookId) {
    const focus = scope.books.find(b => b.id === scope.focusBookId);
    if (focus) return `向《${focus.title}》提问...`;
  }
  if (scope.books.length > 1) return `向本主题提问 · 默认检索全部 ${scope.books.length} 本书`;
  return '向本书提问...';
}

/** 空状态建议问题（静态生成，点击即发送）：仅画布工作台（有 scope）提供。 */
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
