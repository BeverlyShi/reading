/**
 * articleDraft.test.ts — 大纲侧「生成文章」入口的纯逻辑（大纲 2.0 · 阶段 5）
 *
 * 验收：空章 / 空大纲（含只有待整理区的那种）不给生成入口；导出文件名过滤非法字符；
 * 导出的 .md 内容就是生成出来的那段文本，一个字不改。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { canDraftChapter, canDraftOutline, copyDraft, downloadDraft, draftFileName } from '../articleDraft';
import type { SidebarOutline, SidebarOutlineChapter } from '../canvasOutline';

const chapter = (islandId: string, nodeIds: string[]): SidebarOutlineChapter => ({
  islandId,
  title: islandId,
  nodes: nodeIds.map(id => ({ id, kind: 'claim' as const, title: id, children: [] })),
});

const outline = (chapters: SidebarOutlineChapter[], inbox: string[] = []): SidebarOutline => ({
  chapters,
  inbox: inbox.map(id => ({ id, kind: 'claim' as const, title: id, children: [] })),
});

afterEach(() => { vi.restoreAllMocks(); });

describe('入口可用性', () => {
  it('有观点的章才给生成', () => {
    expect(canDraftChapter(chapter('i1', ['c1']))).toBe(true);
    expect(canDraftChapter(chapter('i1', []))).toBe(false);
  });

  it('空大纲 / 只有空章 / 只有待整理区都不给生成', () => {
    expect(canDraftOutline(outline([]))).toBe(false);
    expect(canDraftOutline(outline([chapter('i1', []), chapter('i2', [])]))).toBe(false);
    expect(canDraftOutline(outline([chapter('i1', [])], ['c9']))).toBe(false);
    expect(canDraftOutline(outline([chapter('i1', []), chapter('i2', ['c1'])]))).toBe(true);
  });
});

describe('导出', () => {
  it('文件名过滤路径分隔符等非法字符，空标题有兜底', () => {
    expect(draftFileName('第二章：策略')).toBe('第二章：策略-草稿.md');
    expect(draftFileName('a/b:c*d')).toBe('a_b_c_d-草稿.md');
    expect(draftFileName('   ')).toBe('文章草稿-草稿.md');
  });

  it('导出内容就是生成出来的文本', async () => {
    const text = '## 睡眠债\n\n补觉救不回来。\n';
    let blob: Blob | null = null;
    vi.stubGlobal('URL', {
      createObjectURL: (b: Blob) => { blob = b; return 'blob:draft'; },
      revokeObjectURL: () => {},
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    downloadDraft(text, draftFileName('第二章：策略'));

    expect(click).toHaveBeenCalledOnce();
    expect(blob).not.toBeNull();
    expect(await blob!.text()).toBe(text);
    vi.unstubAllGlobals();
  });

  it('复制走剪贴板，写入的就是草稿正文', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    await copyDraft('## 睡眠债');

    expect(writeText).toHaveBeenCalledWith('## 睡眠债');
    vi.unstubAllGlobals();
  });
});
