import { defaultSchema } from 'rehype-sanitize';
import {
  citationMarkerRegExp,
  citationKey,
  type AIChatMessage,
  type Citation,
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
 * BEV-155：把回答正文里的 [段落 N："片段"] 角标转成可点 <sup>。
 * - 有 citations 时：按 (段落,片段) 映射到该引用的展示序号 no；data-cite 保留 no 供点击查回引用；
 *   映射不到的（模型幻觉/越界，resolveCitations 已丢弃）→ 移除，避免残留丑文本。
 * - 无 citations 时（流式中 / 纯通用回答）：原样返回，角标作为占位文本存在。
 */
export function injectCitationMarkers(body: string, citations: Citation[] | undefined): string {
  if (!citations || citations.length === 0) return body;
  const noByKey = new Map(citations.map(c => [citationKey(c.chunkIndex, c.quote), c.no]));
  return body.replace(citationMarkerRegExp(), (_full, nStr: string, quote: string | undefined) => {
    const no = noByKey.get(citationKey(parseInt(nStr, 10), quote ?? ''));
    return no ? `<sup data-cite="${no}">${no}</sup>` : '';
  });
}
