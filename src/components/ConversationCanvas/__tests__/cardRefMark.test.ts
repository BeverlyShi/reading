/**
 * cardRefMark.test.ts — 卡片引用 mark 的序列化往返（卡片引用与关联卡 · 批 2）
 *
 * 引用只有一条命脉：cardId 得能原样进 HTML、原样出 JSON——落库的是 doc_json，扫引用的
 * 是 cardRefs.ts，中间任何一环丢了属性，连线和弹出就整片失效。点击 / 浮条走人肉验收。
 */
import { describe, it, expect } from 'vitest';
import { Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { CARD_REF_MARK, extractCardRefs } from '@/services/canvas/cardRefs';
import { CardRefMark, cardRefRangeAt } from '../CardRefMark';

const makeEditor = (content?: string) => new Editor({
  extensions: [StarterKit, CardRefMark],
  content,
});

describe('cardRef mark', () => {
  it('AC-注册：mark 名与服务层同一个常量，且不粘连（inclusive=false）', () => {
    const editor = makeEditor();

    expect(editor.schema.marks[CARD_REF_MARK]).toBeTruthy();
    expect(editor.schema.marks[CARD_REF_MARK].spec.inclusive).toBe(false);
    editor.destroy();
  });

  it('AC-出：打上 mark 后渲染成带 data-card-ref 的 span', () => {
    const editor = makeEditor('<p>看看这段</p>');
    editor.chain().setTextSelection({ from: 1, to: 5 })
      .setMark(CARD_REF_MARK, { cardId: 'card-1' }).run();

    const html = editor.getHTML();
    expect(html).toContain('data-card-ref="card-1"');
    expect(html).toContain('class="card-ref"');
    editor.destroy();
  });

  it('AC-进：HTML 里的 data-card-ref 解析回 attrs，能被 extractCardRefs 扫到', () => {
    const editor = makeEditor('<p>看看<span data-card-ref="card-2">这段</span></p>');

    const docJson = JSON.stringify(editor.getJSON());
    expect(extractCardRefs(docJson)).toEqual(['card-2']);
    editor.destroy();
  });

  it('AC-往返：JSON → HTML → JSON 不掉 cardId', () => {
    const first = makeEditor('<p><span data-card-ref="card-3">甲</span>与<span data-card-ref="card-4">乙</span></p>');
    const second = makeEditor(first.getHTML());

    expect(extractCardRefs(JSON.stringify(second.getJSON()))).toEqual(['card-3', 'card-4']);
    first.destroy();
    second.destroy();
  });

  it('AC-取消关联：unsetMark 之后文字还在、引用没了', () => {
    const editor = makeEditor('<p><span data-card-ref="card-5">这段</span></p>');
    editor.chain().selectAll().unsetMark(CARD_REF_MARK).run();

    expect(editor.getText()).toBe('这段');
    expect(extractCardRefs(JSON.stringify(editor.getJSON()))).toEqual([]);
    editor.destroy();
  });
});

/**
 * 悬停浮条的「取消关联」只拆手指底下那一处：范围由 cardRefRangeAt 从一个文档位置左右扩出来
 * （批 4）。同一张卡在一句话里引用两回是常事，多拆一处就是把用户的关联抹了。
 */
describe('cardRefRangeAt', () => {
  it('AC-同目标多处：只圈住位置所在的那一处', () => {
    const editor = makeEditor(
      '<p>甲<span data-card-ref="c1">前</span>乙<span data-card-ref="c1">后</span></p>',
    );
    const doc = editor.state.doc;

    // 文档位置：1=甲, 2=前, 3=乙, 4=后
    expect(cardRefRangeAt(doc, 2, 'c1')).toEqual({ from: 2, to: 3 });
    expect(cardRefRangeAt(doc, 4, 'c1')).toEqual({ from: 4, to: 5 });
    editor.destroy();
  });

  it('AC-跨 mark：被加粗切开的一处引用仍是完整一段', () => {
    const editor = makeEditor(
      '<p><span data-card-ref="c2">前<strong>粗</strong></span></p>',
    );

    expect(cardRefRangeAt(editor.state.doc, 1, 'c2')).toEqual({ from: 1, to: 3 });
    editor.destroy();
  });

  it('AC-认不出：位置上没有这张卡的引用 → null', () => {
    const editor = makeEditor('<p>甲<span data-card-ref="c3">乙</span></p>');
    const doc = editor.state.doc;

    expect(cardRefRangeAt(doc, 1, 'c3')).toBeNull();
    expect(cardRefRangeAt(doc, 2, 'c4')).toBeNull();
    editor.destroy();
  });
});
