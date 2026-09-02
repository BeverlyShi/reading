/**
 * wikiEditorExcerpt.test.tsx — 引用块底部的出处行（段落引用 · 形态一）
 *
 * 出处只存在于围栏属性里（`:::excerpt{src=… block=…}`），正文一个字都没有，那行小字全靠
 * NodeView 现画。所以这里盯三件事：出处按 rel 找得到页、「第 N 段」现读源页面算得对、
 * 源页面/源段落失效时灰掉但不吞摘录（与出处角标同一口径）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';

// 读源页面走 Rust 读盘，测试里换成内存桩；wiki 根同样喂桩值
const readFile = vi.hoisted(() => vi.fn());
vi.mock('@/services/wiki/wikiService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/wiki/wikiService')>()),
  readFile,
}));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (sel: (s: { root: string | null }) => unknown) => sel({ root: '/wiki' }),
}));

const { WikiEditor } = await import('@/components/wiki/WikiEditor');
const { emptyRelations } = await import('@/services/wiki/frontmatter');
const { normalizeLinkTarget } = await import('@/services/wiki/links');
type WikiPage = import('@/services/wiki/wikiIndex').WikiPage;

const SOURCE_PAGE: WikiPage = {
  rel: 'concepts/提取练习.md',
  type: 'concept',
  title: '提取练习',
  status: '未解答',
  createdAt: null,
  mtimeMs: null,
  mergedFrom: [],
  relations: emptyRelations(),
  bookId: null,
  summary: '',
  outLinks: [],
  danglingLinks: [],
  linkNames: [],
  parseWarnings: [],
};

const SOURCE_MARKDOWN = '---\ntype: concept\n---\n\n第一段。\n\n第二段，被引的就是它。 ^k3f9a2\n';

const body = (page: WikiPage) => `:::excerpt{src=${page.rel} block=k3f9a2}\n摘录的整段话。\n:::`;

/** 源页面在不在索引里由 names 决定：给空 Map 就是「来源页面不存在」 */
function renderEditor(page: WikiPage, names: Map<string, WikiPage[]>, onOpenPage = vi.fn()) {
  return render(
    <WikiEditor
      body={body(page)}
      onChange={() => {}}
      names={names}
      rel="outputs/一篇输出.md"
      onOpenPage={onOpenPage}
      kind="output"
    />,
  );
}

const withSource = (page: WikiPage) => new Map([[normalizeLinkTarget(page.title), [page]]]);

describe('引用块的出处行', () => {
  beforeEach(() => {
    readFile.mockReset();
    readFile.mockResolvedValue(SOURCE_MARKDOWN);
  });

  it('画成「出自《页面名》· 第 N 段」，段号是现读源页面算的', async () => {
    const { container } = renderEditor(SOURCE_PAGE, withSource(SOURCE_PAGE));
    await waitFor(() => expect(container.textContent).toContain('第 2 段'));
    expect(container.textContent).toContain('出自《提取练习》');
    // 摘录内容还是正文，出处不落成文字
    expect(container.textContent).toContain('摘录的整段话。');
    expect(container.textContent).not.toContain('src=');
  });

  it('点页面名开栏并定位到源段落', async () => {
    const onOpenPage = vi.fn();
    const { getByText } = renderEditor(SOURCE_PAGE, withSource(SOURCE_PAGE), onOpenPage);
    await waitFor(() => getByText('《提取练习》'));
    getByText('《提取练习》').click();
    expect(onOpenPage).toHaveBeenCalledWith('concepts/提取练习.md', { blockId: 'k3f9a2' });
  });

  it('源段落被删了：不出段号，摘录照旧', async () => {
    // 另起一页：源页面的读盘结果按 rel 缓存 30 秒，同一页在别的用例里已经读过了
    const other: WikiPage = { ...SOURCE_PAGE, rel: 'concepts/间隔练习.md', title: '间隔练习' };
    readFile.mockResolvedValue('---\ntype: concept\n---\n\n源段落已经不在了。\n');
    const { container } = renderEditor(other, withSource(other));
    await waitFor(() => expect(container.textContent).toContain('出自《间隔练习》'));
    expect(container.textContent).not.toContain('· 第');
    expect(container.textContent).toContain('摘录的整段话。');
  });

  it('源页面不在索引里：不可点，也不去读盘', async () => {
    const onOpenPage = vi.fn();
    const { container, getByText } = renderEditor(SOURCE_PAGE, new Map(), onOpenPage);
    await waitFor(() => expect(container.textContent).toContain('出自《提取练习》'));
    getByText('《提取练习》').click();
    expect(onOpenPage).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
  });
});
