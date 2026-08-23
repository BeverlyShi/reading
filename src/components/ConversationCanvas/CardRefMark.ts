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
