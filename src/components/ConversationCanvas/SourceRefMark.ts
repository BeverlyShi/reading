/**
 * SourceRefMark.ts — 材料出处的 TipTap mark（提炼到画布 · 批 3）
 *
 * 形制照 CardRefMark：一段正文文字被标注为「指向库里某个段落块」，`sourceRef { chunkId }`
 * 活在 doc_json 里，没有第二张表。区别只在指向何处——卡片引用指另一张卡，出处引用指原书。
 *
 * 同样**不管点击**：静止态卡片 editable=false，ProseMirror 不派发 handleClick，点击一律由
 * 卡片容器按 `closest('[data-source-ref]')` 认（见 WritingCardNode），再交画布层去跳原文。
 *
 * `inclusive: false`：光标停在出处行末尾继续打字不会把新字也变成出处。
 */
import { Mark, mergeAttributes } from '@tiptap/react';
import { SOURCE_REF_MARK } from '@/services/outline/cardContent';

export const SourceRefMark = Mark.create({
  name: SOURCE_REF_MARK,
  inclusive: false,

  addAttributes() {
    return {
      chunkId: {
        default: null,
        parseHTML: element => element.getAttribute('data-source-ref'),
        renderHTML: attrs => (attrs.chunkId ? { 'data-source-ref': String(attrs.chunkId) } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-source-ref]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'source-ref' }), 0];
  },
});
