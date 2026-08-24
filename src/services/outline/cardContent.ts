/**
 * outline/cardContent.ts — 观点 → 写作卡片正文（提炼到画布 · 批 3）
 *
 * 大纲是事实源，卡片正文是它的投影：一条观点（claim）连同挂在它下面的材料，摊成一份
 * TipTap 文档 JSON。正文 = body 按空行分段；材料 = 一条一个引文块（blockquote），块内
 * 第一段是引文原话、第二段是出处行。库内锚的材料在出处行上打一个 `sourceRef` mark，
 * 画布点它就跳回原书那一处（见 SourceRefMark / CanvasInner.handleSourceRefClick）；
 * 自由出处只是一行普通文字。
 *
 * 纯函数：不碰库、不碰编辑器，吃普通对象出普通对象。文档结构在这一层依旧只当数据看，
 * 与 cardDocs「服务层只搬运不解析」的口径一致——这里是唯一的例外，因为它就是生成器本身。
 */

/** 出处行的 mark type 名。编辑器扩展（SourceRefMark）与这里共用同一个常量。 */
export const SOURCE_REF_MARK = 'sourceRef';

/** 出处行的前缀：两处（chunk 锚 / 自由出处）同一句话，别各写各的。 */
const SOURCE_PREFIX = '出处：';

/** 生成器认得的一条观点（字段名对齐 core 的 OutlineNode，只取用得上的那几个）。 */
export interface ClaimContent {
  text: string;
  body: string | null;
}

/** 生成器认得的一条材料。 */
export interface MaterialContent {
  text: string;
  sourceKind: 'chunk' | 'free' | null;
  sourceChunkId: string | null;
  sourceLabel: string;
}

export interface DocNode {
  type: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  text?: string;
  content?: DocNode[];
}

/** 一段纯文本 → 一个 paragraph：段内的换行走 hardBreak（StarterKit 自带），不丢版式。 */
function paragraph(text: string, marks?: DocNode['marks']): DocNode {
  const lines = text.split('\n');
  const content: DocNode[] = [];
  lines.forEach((line, i) => {
    if (i > 0) content.push({ type: 'hardBreak' });
    if (line) content.push({ type: 'text', ...(marks ? { marks } : {}), text: line });
  });
  return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
}

/** body → 段落数组：空行分段，段内换行保留；空 body → 一段都不给。 */
function bodyParagraphs(body: string | null): DocNode[] {
  const text = (body ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  return text
    .split(/\n\s*\n+/)
    .map(seg => seg.trim())
    .filter(seg => seg !== '')
    .map(seg => paragraph(seg));
}

/**
 * 一条材料 → 一个引文块。出处行两种：
 *   chunk 锚 → 打 sourceRef mark，画布上点得动（chunk 没了就是一行普通文字，见画布层的失效提示）；
 *   自由出处 → 纯文字。出处快照是空的（理论上不该发生）就只留引文，不给一行空的「出处：」。
 */
function materialBlock(material: MaterialContent): DocNode {
  const quote = material.text.trim();
  const label = material.sourceLabel.trim();
  const content: DocNode[] = [];
  if (quote) content.push(paragraph(quote));
  if (label) {
    const anchored = material.sourceKind === 'chunk' && !!material.sourceChunkId;
    content.push(paragraph(
      `${SOURCE_PREFIX}${label}`,
      anchored ? [{ type: SOURCE_REF_MARK, attrs: { chunkId: material.sourceChunkId } }] : undefined,
    ));
  }
  if (content.length === 0) content.push({ type: 'paragraph' });
  return { type: 'blockquote', content };
}

/**
 * 观点 + 材料 → 一份 TipTap 文档。标题不进正文（卡片的 title 单独成列，见 cardDocs）。
 * 一个字都没有时给一个空段落：空 content 的 doc 在编辑器里是非法文档。
 */
export function buildClaimDoc(claim: ClaimContent, materials: MaterialContent[]): DocNode {
  const content: DocNode[] = [
    ...bodyParagraphs(claim.body),
    ...materials.map(materialBlock),
  ];
  return { type: 'doc', content: content.length > 0 ? content : [{ type: 'paragraph' }] };
}

/** 落库用的那一份字符串（与卡片自己 editor.getJSON() 存的是同一种东西）。 */
export function buildClaimDocJson(claim: ClaimContent, materials: MaterialContent[]): string {
  return JSON.stringify(buildClaimDoc(claim, materials));
}
