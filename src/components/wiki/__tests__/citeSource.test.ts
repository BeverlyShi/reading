/**
 * citeSource.test.ts — 「引用段落」拿块 id 的那一步（段落引用 · 场景 2e）
 *
 * 这一步碰的是**别的页面**的磁盘文件，最怕把用户正在编辑的内容冲掉，所以两件事必须钉死：
 * ① 那一段已经有块 id 就直接用，绝不再打第二个；
 * ② 源页面正开在别的栏里编辑时不许写盘——改走那只编辑器的 transaction，由它自己的自动保存落盘。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Editor } from '@tiptap/react';

const readFile = vi.hoisted(() => vi.fn());
const writeFile = vi.hoisted(() => vi.fn());
vi.mock('@/services/wiki/wikiService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/wiki/wikiService')>()),
  readFile,
  writeFile,
}));
// 归属指纹要落库，测试里不关心
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: vi.fn().mockResolvedValue(undefined) }));

const { ensureSourceBlockId, excerptFromTarget, openEditorsFor, registerWikiEditor } =
  await import('@/components/wiki/citeSource');
const { wikiEditorExtensions } = await import('@/components/wiki/wikiEditorExtensions');
const { BLOCK_ID_RE, listCitableBlocks } = await import('@/services/wiki/blockIds');
const { parseExcerptSource } = await import('@/services/wiki/refClipboard');
const { docToMarkdown, markdownToDoc } = await import('@/services/wiki/markdownRoundtrip');

const SOURCE = '---\ntype: concept\n---\n\n第一段。\n\n第二段，被引的就是它。\n\n第三段。 ^k3f9a2\n';
const REL = 'concepts/提取练习.md';

const blockAt = (index: number) => {
  const hit = listCitableBlocks(SOURCE).find(b => b.index === index);
  if (!hit) throw new Error(`没有第 ${index} 块`);
  return hit;
};

function openEditor(markdown: string): Editor {
  return new Editor({ extensions: wikiEditorExtensions, content: markdownToDoc(markdown) });
}

describe('ensureSourceBlockId', () => {
  beforeEach(() => {
    readFile.mockReset().mockResolvedValue(SOURCE);
    writeFile.mockReset().mockResolvedValue(undefined);
  });

  it('那一段已经有块 id：直接用，不读盘也不写盘', async () => {
    const got = await ensureSourceBlockId('/wiki', REL, blockAt(3));
    expect(got).toEqual({ ok: true, blockId: 'k3f9a2', wrote: false });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('没有块 id：现打一个写回源页面，正文其余部分一个字节不动', async () => {
    const got = await ensureSourceBlockId('/wiki', REL, blockAt(2));
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    expect(BLOCK_ID_RE.test(got.blockId)).toBe(true);
    expect(got.wrote).toBe(true);
    const [, , written] = writeFile.mock.calls[0];
    expect(written).toBe(SOURCE.replace('被引的就是它。', `被引的就是它。 ^${got.blockId}`));
  });

  it('源页面正开着编辑：id 打进那只编辑器，一个字都不往盘上写', async () => {
    const editor = openEditor('第一段。\n\n第二段，被引的就是它。\n\n第三段。 ^k3f9a2');
    const off = registerWikiEditor(REL, editor);
    try {
      const got = await ensureSourceBlockId('/wiki', REL, blockAt(2));
      expect(got.ok).toBe(true);
      if (!got.ok) return;
      expect(writeFile).not.toHaveBeenCalled();
      expect(got.wrote).toBe(false);
      // id 就在编辑器的文档里，它自己的自动保存会把它带上
      expect(docToMarkdown(editor.getJSON())).toContain(`被引的就是它。 ^${got.blockId}`);
    } finally {
      off();
      editor.destroy();
    }
  });

  it('开着的编辑器里那一段已经改过（对不上）：宁可不写，也不赌一次覆盖', async () => {
    const editor = openEditor('第一段。\n\n这一句刚被改写过。');
    const off = registerWikiEditor(REL, editor);
    try {
      expect(await ensureSourceBlockId('/wiki', REL, blockAt(2))).toEqual({ ok: false });
      expect(writeFile).not.toHaveBeenCalled();
    } finally {
      off();
      editor.destroy();
    }
  });

  it('注销之后就不再算「开着」，退回直接写盘', async () => {
    const editor = openEditor('第一段。\n\n第二段，被引的就是它。');
    registerWikiEditor(REL, editor)();
    expect(openEditorsFor(REL)).toEqual([]);
    const got = await ensureSourceBlockId('/wiki', REL, blockAt(2));
    expect(got.ok).toBe(true);
    expect(writeFile).toHaveBeenCalledTimes(1);
    editor.destroy();
  });
});

describe('excerptFromTarget', () => {
  it('落成引用块：摘录是正文，出处只在围栏属性里', () => {
    const node = excerptFromTarget({ rel: REL, title: '提取练习', blockId: 'k3f9a2', text: '被引的就是它。' });
    expect(node.type).toBe('wikiContainer');
    expect(node.attrs?.name).toBe('excerpt');
    expect(parseExcerptSource(String(node.attrs?.attrsRaw))).toEqual({ rel: REL, blockId: 'k3f9a2' });
    expect(node.content).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: '被引的就是它。' }] },
    ]);
  });

  it('软换行的多行摘录拆成多段', () => {
    const node = excerptFromTarget({ rel: REL, title: '提取练习', blockId: 'k3f9a2', text: '上半句，\n下半句。' });
    expect(node.content).toHaveLength(2);
  });
});
