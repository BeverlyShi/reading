import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { buildWikiIndex, updateWikiIndexPage } from '@/services/wiki/wikiIndex';
import { setQuestionStatus } from '@/services/wiki/frontmatter';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { buildRelationMap } from '@/services/wiki/relationMap';
import { useTopicDraftIndex } from '../useTopicDraftIndex';

const rel = 'questions/主题.md';
const source = 'concepts/文章.md';
const native = (body: string, bookIds: string[] = []) => serializeNativeTopic(migrateTopicMarkdown(
  `---\nbook_ids: ${JSON.stringify(bookIds)}\n---\n\n${body}`,
));
const baseline = native('正文');

async function fixture() {
  const files: Record<string, string> = { [rel]: baseline, [source]: '文章正文' };
  return buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath, isDir: false })),
    readFile: async path => files[path],
  });
}

describe('主题草稿关系实时更新', () => {
  it('改研究状态立即进投影，不等落盘', async () => {
    const index = await fixture();
    const { result, rerender } = renderHook(({ text }) => useTopicDraftIndex(index, rel, text), { initialProps: { text: baseline } });
    rerender({ text: setQuestionStatus(baseline, '已回答') });
    expect(result.current.byRel.get(rel)?.status).toBe('已回答');
  });

  it('只改变引用的书籍上下文也立即刷新分组投影', async () => {
    const index = await fixture();
    const linked = migrateTopicMarkdown(`[[${source}]]`);
    linked.doc.content![0].content![0].attrs!.bookId = 'book-1';
    const { result, rerender } = renderHook(({ text }) => useTopicDraftIndex(index, rel, text), {
      initialProps: { text: serializeNativeTopic(linked) },
    });
    const previous = result.current;
    linked.doc.content![0].content![0].attrs!.bookId = 'book-2';
    rerender({ text: serializeNativeTopic(linked) });
    expect(result.current).not.toBe(previous);
    expect(result.current.byRel.get(rel)?.referenceBooks).toEqual({ [source]: 'book-2' });
  });

  it('未保存的原生链接立即产生资料关系与图边，继续输入不重建，删除与撤销同步', async () => {
    const index = await fixture();
    const { result, rerender } = renderHook(({ text }) => useTopicDraftIndex(index, rel, text), {
      initialProps: { text: baseline },
    });
    const linked = native(`正文 [[${source}]]`);
    act(() => rerender({ text: linked }));
    const projected = result.current;
    expect(projected.byRel.get(rel)?.outLinks).toEqual([source]);
    expect(projected.backlinks.get(source)).toContain(rel);
    expect(buildRelationMap(projected, []).edges.some(edge => edge.relations.some(
      relation => relation.source === `page:${rel}` && relation.target === `page:${source}`,
    ))).toBe(true);
    expect(index.byRel.get(rel)?.outLinks).toEqual([]);

    act(() => rerender({ text: native(`继续输入 [[${source}]]`) }));
    expect(result.current).toBe(projected);
    act(() => rerender({ text: baseline }));
    expect(result.current.byRel.get(rel)?.outLinks).toEqual([]);
    expect(buildRelationMap(result.current, []).edges).toHaveLength(0);
    act(() => rerender({ text: linked }));
    expect(result.current.byRel.get(rel)?.outLinks).toEqual([source]);
  });

  it('添加和解除原书关联实时进入图谱', async () => {
    const index = await fixture();
    const { result, rerender } = renderHook(({ text }) => useTopicDraftIndex(index, rel, text), {
      initialProps: { text: baseline },
    });
    rerender({ text: native('正文', ['book-1']) });
    expect(result.current.byRel.get(rel)?.bookIds).toEqual(['book-1']);
    expect(buildRelationMap(result.current, []).nodes.some(node => node.id === 'book:book-1')).toBe(true);
    rerender({ text: baseline });
    expect(buildRelationMap(result.current, []).nodes.some(node => node.id === 'book:book-1')).toBe(false);
  });

  it('关闭草稿投影回到原索引；持久索引刷新也不能盖掉当前草稿', async () => {
    const index = await fixture();
    const { result, rerender } = renderHook(({ base, text }) => useTopicDraftIndex(base, rel, text), {
      initialProps: { base: index, text: native(`[[${source}]]`) as string | null },
    });
    const refreshed = updateWikiIndexPage(index, rel, baseline, 10);
    rerender({ base: refreshed, text: native(`[[${source}]]`) });
    expect(result.current.byRel.get(rel)?.outLinks).toEqual([source]);
    rerender({ base: refreshed, text: null });
    expect(result.current).toBe(refreshed);
  });
});
