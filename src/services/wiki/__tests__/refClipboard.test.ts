/**
 * refClipboard.test.ts — 带出处的复制/粘贴（段落引用）
 *
 * 三件事：私有剪贴板数据的编解码（别人写的数据一律不认）；粘进来的内容落成哪种形态
 * （整段/多段 → 引用块，段内一小句 → 正文 + 句尾角标）；以及形态二补角标的对应关系——
 * 块数对得上就一一对应，对不上宁可只标最后一块，也不能把出处安到不是它的段落上。
 *
 * 形态判定那一组走真实剪贴板一趟（选区 → serializeForClipboard → pasteHTML），
 * 不是拿手搓的 JSON 比划：判据错了整个功能就是错的，只有真编辑器说了算。
 */
import { describe, it, expect } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/react';
import { docToMarkdown, markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import { wikiEditorExtensions } from '@/components/wiki/wikiEditorExtensions';
import {
  appendCitations,
  decodeRefPayload,
  encodeRefPayload,
  excerptAttrsRaw,
  excerptBlock,
  isWholeBlockCopy,
  pageTitleFromRel,
  parseExcerptSource,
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

// ── 形态一：引用块 ────────────────────────────────────────────────────────

const SOURCE = '第一段文字。 ^k3f9a2\n\n第二段文字。 ^ab12cd';

/** 复制 SOURCE 两段时剪贴板上的那份私有数据（text 是源块的全文，判定形态时要比对它） */
const COPIED: RefPayload = {
  ...PAYLOAD,
  blocks: [
    { blockId: 'k3f9a2', text: '第一段文字。' },
    { blockId: 'ab12cd', text: '第二段文字。' },
  ],
};

/**
 * 走一趟真实剪贴板：在源编辑器里选中 [from, to)，序列化成 html，再粘进另一只编辑器，
 * 拿到 handlePaste 收到的那份 slice 的顶层节点——与 WikiEditor 里的路径完全一致。
 */
function pasteThroughClipboard(from: number, to: number): JSONContent[] {
  const src = new Editor({ extensions: wikiEditorExtensions, content: markdownToDoc(SOURCE) });
  const captured: JSONContent[][] = [];
  const dst = new Editor({
    extensions: wikiEditorExtensions,
    content: markdownToDoc('目标页正文'),
    editorProps: {
      handlePaste: (_view, _event, slice) => {
        captured.push((slice.content.toJSON() as JSONContent[] | null) ?? []);
        return true;
      },
    },
  });
  try {
    src.commands.setTextSelection({ from, to });
    const { dom } = src.view.serializeForClipboard(src.state.selection.content());
    dst.view.pasteHTML(dom.innerHTML, { clipboardData: { getData: () => '' } } as unknown as ClipboardEvent);
    return captured[0] ?? [];
  } finally {
    src.destroy();
    dst.destroy();
  }
}

describe('形态判定', () => {
  it('整段复制 → 引用块', () => {
    const nodes = pasteThroughClipboard(1, 1 + '第一段文字。'.length);
    expect(nodes).toHaveLength(1);
    expect(isWholeBlockCopy(nodes, { ...COPIED, blocks: COPIED.blocks.slice(0, 1) })).toBe(true);
  });

  it('多段复制 → 引用块', () => {
    const nodes = pasteThroughClipboard(1, 1 + '第一段文字。'.length + 2 + '第二段文字。'.length);
    expect(nodes).toHaveLength(2);
    expect(isWholeBlockCopy(nodes, COPIED)).toBe(true);
  });

  it('句内一小句复制 → 不是引用块（走出处角标）', () => {
    const nodes = pasteThroughClipboard(2, 5);
    expect(nodes).toHaveLength(1);
    expect(isWholeBlockCopy(nodes, { ...COPIED, blocks: COPIED.blocks.slice(0, 1) })).toBe(false);
  });

  it('块数与来源块数对不上时不算整段', () => {
    expect(isWholeBlockCopy([para('第一段文字。')], COPIED)).toBe(false);
    expect(isWholeBlockCopy([], COPIED)).toBe(false);
  });
});

describe('引用块的出处属性', () => {
  it('拼出来再拆回去还是同一处', () => {
    const raw = excerptAttrsRaw('concepts/提取练习.md', 'k3f9a2');
    expect(raw).toBe('{src=concepts/提取练习.md block=k3f9a2}');
    expect(parseExcerptSource(raw)).toEqual({ rel: 'concepts/提取练习.md', blockId: 'k3f9a2' });
  });

  it('rel 里有空格就加引号，拆回来仍是原值', () => {
    const raw = excerptAttrsRaw('concepts/提 取.md', 'k3f9a2');
    expect(raw).toBe('{src="concepts/提 取.md" block=k3f9a2}');
    expect(parseExcerptSource(raw)).toEqual({ rel: 'concepts/提 取.md', blockId: 'k3f9a2' });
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
