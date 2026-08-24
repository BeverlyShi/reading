/**
 * CardRefMark.ts — 卡片引用的 TipTap mark（卡片引用与关联卡 · 批 2）
 *
 * 引用不是节点而是 mark：一段正文文字被「标注为指向另一张卡」，删字、改字、复制粘贴
 * 都跟着文字走，不在文档里留下额外的占位物。mark 的 type 名与服务层（cardRefs.ts）共用
 * 同一个常量——扫 doc_json 找引用的那份纯函数认的就是它。
 *
 * `inclusive: false`：光标停在引用文字末尾继续打字不会延续引用，否则句子越写越长、
 * 整句都变成一个链接。
 *
 * **本文件不管点击**。静止态的卡片 editable=false，ProseMirror 此时不派发 handleClick，
 * 点击一律由卡片容器按 `closest('[data-card-ref]')` 处理（见 WritingCardNode）。
 */
import { Mark, mergeAttributes } from '@tiptap/react';
import type { Node as PMNode } from '@tiptap/pm/model';
import { CARD_REF_MARK } from '@/services/canvas/cardRefs';

export const CardRefMark = Mark.create({
  name: CARD_REF_MARK,
  inclusive: false,

  addAttributes() {
    return {
      cardId: {
        default: null,
        parseHTML: element => element.getAttribute('data-card-ref'),
        renderHTML: attrs => (attrs.cardId ? { 'data-card-ref': String(attrs.cardId) } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-card-ref]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'card-ref' }), 0];
  },
});

/**
 * 某个文档位置上那一处引用的覆盖范围（卡片引用与关联卡 · 批 4）。
 *
 * 同一张目标卡可以在一张卡里被引用好几处，悬停浮条上的「取消关联」只该拆掉手指底下那一处——
 * 所以先用 `view.posAtDOM(span, 0)` 把 DOM 上的 span 换算成文档位置，再由这里沿着该位置
 * 左右吃掉相邻的同 cardId 文本段（加粗之类的别的 mark 会把一段引用切成好几个 text 节点）。
 * 位置落在别的地方（文档刚被改过、span 已经不在了）→ null，调用方当没点过。
 */
export function cardRefRangeAt(doc: PMNode, pos: number, cardId: string): { from: number; to: number } | null {
  const at = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(at);
  const pieces: Array<{ from: number; to: number; ref: boolean }> = [];
  let offset = $pos.start();
  $pos.parent.forEach(child => {
    const from = offset;
    offset += child.nodeSize;
    pieces.push({
      from,
      to: offset,
      ref: child.marks.some(m => m.type.name === CARD_REF_MARK && m.attrs.cardId === cardId),
    });
  });

  // 命中优先按「位置落在这段之内」算；正好压在两段交界上（引用的第一个字）时退一步认右边那段
  let index = pieces.findIndex(p => p.ref && p.from <= at && at < p.to);
  if (index < 0) index = pieces.findIndex(p => p.ref && p.from <= at && at <= p.to);
  if (index < 0) return null;

  let start = index;
  let end = index;
  while (start > 0 && pieces[start - 1].ref) start -= 1;
  while (end < pieces.length - 1 && pieces[end + 1].ref) end += 1;
  return { from: pieces[start].from, to: pieces[end].to };
}
