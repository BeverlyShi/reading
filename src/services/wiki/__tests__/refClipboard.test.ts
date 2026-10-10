/**
 * refClipboard.test.ts — 带出处的复制/粘贴（段落引用）
 *
 * 两件事：私有剪贴板数据的编解码（别人写的数据一律不认）；以及补角标的对应关系——
 * 块数对得上就一一对应，对不上宁可只标最后一块，也不能把出处安到不是它的段落上。
 *
 * 粘贴不再分形态（整段也是正文 + 句尾角标），端到端那一路由 WikiEditor.clipboard 钉。
 */
import { describe, it, expect } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/react';
import { docToMarkdown } from '@/services/wiki/markdownRoundtrip';
import { wikiEditorExtensions } from '@/components/wiki/wikiEditorExtensions';
import {
  appendBookCitations,
  appendCitations,
  decodeRefPayload,
  encodeRefPayload,
  excerptAttrsRaw,
  excerptBlock,
  pageTitleFromRel,
  isBookRefPayload,
  parseExcerptSource,
  type BookRefPayload,
  type RefPayload,
} from '../refClipboard';

const PAYLOAD: RefPayload = {
  v: 1,
  rel: 'concepts/折现率.md',
  title: '折现率',
  blocks: [
    { blockId: 'k3f9a2', text: '第一段' },
    { blockId: 'ab12cd', text: '第二段' },
  ],
};

const BOOK_PAYLOAD: BookRefPayload = {
  v: 1,
  kind: 'book',
  bookId: 'b1',
  blocks: [
    { position: 'para:3', text: '原文第一段' },
    { position: 'para:4', text: '原文第二段' },
  ],
};

const para = (text: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });

describe('私有剪贴板数据', () => {
  it('编码再解码还是原来那份', () => {
    expect(decodeRefPayload(encodeRefPayload(PAYLOAD))).toEqual(PAYLOAD);
  });

  it('不是我们写的数据一律不认', () => {
    expect(decodeRefPayload(null)).toBeNull();
    expect(decodeRefPayload('')).toBeNull();
    expect(decodeRefPayload('随便一段文字')).toBeNull();
    expect(decodeRefPayload(JSON.stringify({ v: 2, rel: 'a', title: 'a', blocks: [] }))).toBeNull();
    expect(decodeRefPayload(JSON.stringify({ v: 1, rel: 'a', title: 'a' }))).toBeNull();
    expect(decodeRefPayload(JSON.stringify({ v: 1, rel: 'a', title: 'a', blocks: [{ blockId: 1 }] }))).toBeNull();
  });

  it('标题就是文件名', () => {
    expect(pageTitleFromRel('concepts/折现率.md')).toBe('折现率');
  });
});

describe('appendCitations', () => {
  it('块数与来源块数相同：一一对应', () => {
    const out = appendCitations([para('甲'), para('乙')], PAYLOAD);
    expect(out.map(n => n.content?.[1]?.attrs?.blockId)).toEqual(['k3f9a2', 'ab12cd']);
    expect(out[0].content?.[1]?.attrs?.raw).toBe('[[折现率#^k3f9a2]]');
  });

  it('块数对不上：只给最后一个能挂的块补第一段的出处', () => {
    const out = appendCitations([para('甲'), para('乙'), para('丙')], PAYLOAD);
    expect(out[0].content).toHaveLength(1);
    expect(out[1].content).toHaveLength(1);
    expect(out[2].content?.[1]?.attrs?.blockId).toBe('k3f9a2');
  });

  it('来源块为空（复制的内容本来就带着出处）：一个都不补', () => {
    const nodes = [para('甲')];
    expect(appendCitations(nodes, { ...PAYLOAD, blocks: [] })).toEqual(nodes);
    expect(appendCitations(nodes, { ...PAYLOAD, blocks: [] })[0]).toBe(nodes[0]);
  });

  it('从摘录页复制：段尾的书角标剥掉，只留摘录页自己的出处', () => {
    const excerpt: JSONContent = {
      type: 'paragraph',
      content: [
        { type: 'text', text: '原文一段 ' },
        { type: 'wikiLink', attrs: { raw: '[[book:b1?pos=para%3A3]]', target: 'book:b1?pos=para%3A3', alias: null, blockId: null } },
      ],
    };
    const out = appendCitations([excerpt], { ...PAYLOAD, blocks: PAYLOAD.blocks.slice(0, 1) });
    expect(out[0].content?.map(node => node.attrs?.raw ?? node.text))
      .toEqual(['原文一段 ', '[[折现率#^k3f9a2]]']);
  });

  it('带别名的书链接不是角标，照原样跟着走', () => {
    const link: JSONContent = {
      type: 'paragraph',
      content: [{ type: 'wikiLink', attrs: { raw: '[[book:b1|某本书]]', target: 'book:b1', alias: '某本书', blockId: null } }],
    };
    const out = appendCitations([link], { ...PAYLOAD, blocks: [] });
    expect(out[0].content).toHaveLength(1);
  });

  it('挂不进行内节点的块跳过', () => {
    const table: JSONContent = { type: 'wikiRawBlock', content: [{ type: 'text', text: '<div></div>' }] };
    const out = appendCitations([para('甲'), table], PAYLOAD);
    expect(out[1]).toBe(table);
  });
});

describe('补出来的角标进编辑器再存回磁盘', () => {
  it('就是 `[[页面#^块id]]`', () => {
    const nodes = appendCitations([para('输出页里的一句话。')], { ...PAYLOAD, blocks: PAYLOAD.blocks.slice(0, 1) });
    const editor = new Editor({ extensions: wikiEditorExtensions, content: { type: 'doc', content: nodes } });
    try {
      expect(docToMarkdown(editor.getJSON())).toBe('输出页里的一句话。[[折现率#^k3f9a2]]');
    } finally {
      editor.destroy();
    }
  });
});

// ── 阅读器里复制的原文 ────────────────────────────────────────────────────

describe('从阅读器复制来的那一份', () => {
  it('编码再解码还是原来那份', () => {
    expect(decodeRefPayload(encodeRefPayload(BOOK_PAYLOAD))).toEqual(BOOK_PAYLOAD);
  });

  it('两种来源分得开', () => {
    expect(isBookRefPayload(decodeRefPayload(encodeRefPayload(BOOK_PAYLOAD))!)).toBe(true);
    expect(isBookRefPayload(decodeRefPayload(encodeRefPayload(PAYLOAD))!)).toBe(false);
  });

  it('没有 kind 的老数据仍解得开，仍是页出处', () => {
    const old = JSON.stringify({ v: 1, rel: 'concepts/折现率.md', title: '折现率', blocks: PAYLOAD.blocks });
    const payload = decodeRefPayload(old);
    expect(payload).toEqual(PAYLOAD);
    expect(isBookRefPayload(payload!)).toBe(false);
  });

  it('缺书、位置类型不对的一律不认', () => {
    expect(decodeRefPayload(JSON.stringify({ v: 1, kind: 'book', blocks: [] }))).toBeNull();
    expect(decodeRefPayload(JSON.stringify({ v: 1, kind: 'book', bookId: 'b1' }))).toBeNull();
    expect(decodeRefPayload(JSON.stringify({ v: 1, kind: 'book', bookId: 'b1', blocks: [{ position: 3, text: '甲' }] }))).toBeNull();
    expect(decodeRefPayload(JSON.stringify({ v: 1, kind: '别的', bookId: 'b1', blocks: [] }))).toBeNull();
  });

  it('没有位置也算一份（转写稿）', () => {
    const raw = JSON.stringify({ v: 1, kind: 'book', bookId: 'b1', blocks: [{ position: null, text: '甲' }] });
    expect(decodeRefPayload(raw)).toEqual({ v: 1, kind: 'book', bookId: 'b1', blocks: [{ position: null, text: '甲' }] });
  });
});

describe('appendBookCitations', () => {
  it('块数与来源段数相同：每段挂自己的位置', () => {
    const out = appendBookCitations([para('甲'), para('乙')], BOOK_PAYLOAD);
    expect(out.map(n => n.content?.[1]?.attrs?.raw))
      .toEqual(['[[book:b1?pos=para%3A3]]', '[[book:b1?pos=para%3A4]]']);
  });

  it('块数对不上：只给最后一个能挂的块补第一段的位置', () => {
    const out = appendBookCitations([para('甲'), para('乙'), para('丙')], BOOK_PAYLOAD);
    expect(out[0].content).toHaveLength(1);
    expect(out[1].content).toHaveLength(1);
    expect(out[2].content?.[1]?.attrs?.raw).toBe('[[book:b1?pos=para%3A3]]');
  });

  it('没有位置（转写稿）：角标只指这本书', () => {
    const out = appendBookCitations([para('甲')], { ...BOOK_PAYLOAD, blocks: [{ position: null, text: '甲' }] });
    expect(out[0].content?.[1]?.attrs?.raw).toBe('[[book:b1]]');
  });

  it('来源段为空：一个都不补', () => {
    const nodes = [para('甲')];
    expect(appendBookCitations(nodes, { ...BOOK_PAYLOAD, blocks: [] })[0]).toBe(nodes[0]);
  });

  it('挂不进行内节点的块跳过', () => {
    const table: JSONContent = { type: 'wikiRawBlock', content: [{ type: 'text', text: '<div></div>' }] };
    const out = appendBookCitations([para('甲'), table], BOOK_PAYLOAD);
    expect(out[1]).toBe(table);
  });

  it('补出来的角标存回磁盘就是 `[[book:<id>?pos=…]]`', () => {
    const nodes = appendBookCitations([para('原文一段。')], { ...BOOK_PAYLOAD, blocks: BOOK_PAYLOAD.blocks.slice(0, 1) });
    const editor = new Editor({ extensions: wikiEditorExtensions, content: { type: 'doc', content: nodes } });
    try {
      expect(docToMarkdown(editor.getJSON())).toBe('原文一段。[[book:b1?pos=para%3A3]]');
    } finally {
      editor.destroy();
    }
  });
});

// ── 形态一：引用块（只由斜杠菜单的「引用段落」产生）────────────────────────

describe('引用块的出处属性', () => {
  it('拼出来再拆回去还是同一处', () => {
    const raw = excerptAttrsRaw('concepts/提取练习.md', 'k3f9a2');
    expect(raw).toBe('{src=concepts/提取练习.md block=k3f9a2}');
    expect(parseExcerptSource(raw)).toEqual({ kind: 'page', rel: 'concepts/提取练习.md', blockId: 'k3f9a2' });
  });

  it('rel 里有空格就加引号，拆回来仍是原值', () => {
    const raw = excerptAttrsRaw('concepts/提 取.md', 'k3f9a2');
    expect(raw).toBe('{src="concepts/提 取.md" block=k3f9a2}');
    expect(parseExcerptSource(raw)).toEqual({ kind: 'page', rel: 'concepts/提 取.md', blockId: 'k3f9a2' });
  });

  it('没有出处的普通摘录块不算引用块', () => {
    expect(parseExcerptSource('')).toBeNull();
    expect(parseExcerptSource('{src=concepts/提取练习.md}')).toBeNull();
  });
});

describe('引用块进编辑器再存回磁盘', () => {
  it('就是带出处属性的 `:::excerpt`', () => {
    const nodes = [para('摘录的整段话。')];
    const editor = new Editor({
      extensions: wikiEditorExtensions,
      content: { type: 'doc', content: [excerptBlock(nodes, PAYLOAD)] },
    });
    try {
      expect(docToMarkdown(editor.getJSON())).toBe(
        ':::excerpt{src=concepts/折现率.md block=k3f9a2}\n摘录的整段话。\n:::',
      );
    } finally {
      editor.destroy();
    }
  });
});
