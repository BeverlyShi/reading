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
import { CardRefMark } from '../CardRefMark';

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
