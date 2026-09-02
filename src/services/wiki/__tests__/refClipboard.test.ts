/**
 * refClipboard.test.ts — 带出处的复制/粘贴（段落引用 · 形态二）
 *
 * 两件事：私有剪贴板数据的编解码（别人写的数据一律不认），以及给粘进来的块补出处角标——
 * 块数对得上就一一对应，对不上宁可只标最后一块，也不能把出处安到不是它的段落上。
 * 最后钉一条端到端：补出来的角标进得了编辑器 schema，存回磁盘就是 `[[页面#^块id]]`。
 */
import { describe, it, expect } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/react';
import { docToMarkdown } from '@/services/wiki/markdownRoundtrip';
import { wikiEditorExtensions } from '@/components/wiki/wikiEditorExtensions';
import {
  appendCitations,
  decodeRefPayload,
  encodeRefPayload,
  pageTitleFromRel,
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
    expect(appendCitations(nodes, { ...PAYLOAD, blocks: [] })).toBe(nodes);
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
