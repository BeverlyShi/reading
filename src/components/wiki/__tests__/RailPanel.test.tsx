/**
 * RailPanel.test.tsx — 右栏按栏数分级降级（局部关系图 · 右栏三档）
 *
 * 钉三件事：三档各出各的形态（整块 / 文字栏 / 图标轨）、悬浮层开得起也关得掉、
 * 悬浮层的 Esc 只收自己不牵连别人（栏区的 Esc 监听在冒泡阶段，这里必须拦下）。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { PageBrief, RailPanel, type RailTier } from '@/components/wiki/RailPanel';
import { countOutputCitations } from '@/components/wiki/OutputCitations';
import { buildNameIndex } from '@/services/wiki/pageView';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';

// 关系图会查书名（Tauri）：这里只关心右栏出的是谁，桩掉即可
vi.mock('@/services/bookService', () => ({ getBookDigests: vi.fn().mockResolvedValue([]) }));

const CENTER = 'questions/久期是什么.md';
const FILES: Record<string, string> = {
  [CENTER]: '---\nstatus: 未解答\n---\n\n正文引了 [[折现率]]。',
  'concepts/折现率.md': '---\n---\n\n内容\n',
  '输出/文章.md': '文章里引了 [[久期是什么]]。',
};

function memoryPorts(files: Record<string, string>): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({
    relPath: rel, name: rel.split('/').pop()!, isDir: false,
  }));
  return { listTree: async () => tree, readFile: async (rel: string) => files[rel] ?? '' };
}

async function renderRail(tier: RailTier, sidebar?: () => React.ReactNode, onResetMap?: () => void) {
  const index: WikiIndex = await buildWikiIndex(memoryPorts(FILES));
  render(
    <RailPanel
      tier={tier}
      page={index.byRel.get(CENTER)!}
      isMain
      index={index}
      names={buildNameIndex(index)}
      openRels={new Set()}
      aside={<div>主页元信息</div>}
      sidebar={sidebar}
      onOpenPage={vi.fn()}
      onResetMap={onResetMap}
    />,
  );
  return index;
}

describe('RailPanel · 三档', () => {
  it('full 档就是今天那块 400 右栏：图与元信息都直接在里面', async () => {
    await renderRail('full');
    expect(screen.getByTestId('relation-map-container')).toBeTruthy();
    expect(screen.getByText('主页元信息')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '局部关系图' })).toBeNull();
    // 整块右栏不是悬浮层，没得关：关闭按钮只跟着 onClose 走
    expect(screen.queryByRole('button', { name: '关闭' })).toBeNull();
  });

  it('text 档收起图只留元信息，按钮点开才出图', async () => {
    await renderRail('text');
    expect(screen.queryByTestId('relation-map-container')).toBeNull();
    expect(screen.getByText('主页元信息')).toBeTruthy();
    fireEvent.click(screen.getByText('局部关系图'));
    expect(screen.getByTestId('relation-map-container')).toBeTruthy();
  });

  it('icon 档只剩竖排页名与一个图标按钮，元信息也收进悬浮层', async () => {
    await renderRail('icon');
    expect(screen.getByTitle('久期是什么')).toBeTruthy();
    expect(screen.queryByText('主页元信息')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '局部关系图' }));
    expect(screen.getByTestId('relation-map-container')).toBeTruthy();
    expect(screen.getByText('主页元信息')).toBeTruthy();
  });

  it('悬浮层只保留一行标题和关闭入口，放大由地图自己提供', async () => {
    await renderRail('icon');
    fireEvent.click(screen.getByRole('button', { name: '局部关系图' }));
    expect(screen.queryByText('局部关系图 · 久期是什么')).toBeNull();
    expect(screen.getAllByRole('button', { name: '关闭' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '放大知识库地图' })).toBeNull();
  });

  it('重新打开侧边图标才回主页，关闭不会重置探索状态', async () => {
    const onResetMap = vi.fn();
    await renderRail('icon', undefined, onResetMap);
    fireEvent.click(screen.getByRole('button', { name: '局部关系图' }));
    expect(onResetMap).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onResetMap).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '局部关系图' }));
    expect(onResetMap).toHaveBeenCalledTimes(2);
  });

  it('icon 档出被引数角标：这一页被一篇输出引用过', async () => {
    await renderRail('icon');
    expect(screen.getByTitle('被 1 篇输出引用')).toBeTruthy();
  });

  it('悬浮层：关闭按钮收得掉，Esc 也收得掉且不往下传（栏区的 Esc 不该同时触发）', async () => {
    await renderRail('icon');
    fireEvent.click(screen.getByRole('button', { name: '局部关系图' }));
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByTestId('relation-map-container')).toBeNull();

    const bubbled = vi.fn();
    window.addEventListener('keydown', bubbled);
    fireEvent.click(screen.getByRole('button', { name: '局部关系图' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    window.removeEventListener('keydown', bubbled);
    expect(screen.queryByTestId('relation-map-container')).toBeNull();
    expect(bubbled).not.toHaveBeenCalled();
  });

  it('给了 sidebar：图标换线索面板，点开渲染面板本身，不出被引数', async () => {
    await renderRail('icon', () => <div>面板正文</div>);
    expect(screen.queryByTitle('被 1 篇输出引用')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '线索面板' }));
    expect(screen.getByText('面板正文')).toBeTruthy();
    expect(screen.queryByTestId('relation-map-container')).toBeNull();
    // 线索面板自己没有关闭入口，外层标题行与那个 X 得留着
    expect(screen.getByText('线索面板 · 久期是什么')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByText('面板正文')).toBeNull();
  });

  it('地图在上层时 Escape 不会连带关闭小图浮层', async () => {
    await renderRail('icon');
    fireEvent.click(screen.getByRole('button', { name: '局部关系图' }));
    const map = document.createElement('div');
    map.dataset.knowledgeMap = 'true';
    document.body.appendChild(map);
    try {
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.getByTestId('relation-map-container')).toBeTruthy();
    } finally { map.remove(); }
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('relation-map-container')).toBeNull();
  });
});

describe('PageBrief', () => {
  it('非主栏聚焦时出状态与相关概念（都从索引现算），被引数那行已删', async () => {
    const index = await buildWikiIndex(memoryPorts(FILES));
    const onOpenPage = vi.fn();
    render(
      <PageBrief
        page={index.byRel.get(CENTER)!}
        index={index}
        names={buildNameIndex(index)}
        onOpenPage={onOpenPage}
      />,
    );
    expect(screen.getByText('未解答')).toBeTruthy();
    expect(screen.queryByText('被 1 篇输出引用')).toBeNull();
    fireEvent.click(screen.getByText('折现率'));
    expect(onOpenPage).toHaveBeenCalledWith('concepts/折现率.md');
  });
});

describe('countOutputCitations', () => {
  it('入链里只数输出页', async () => {
    const index = await buildWikiIndex(memoryPorts(FILES));
    expect(countOutputCitations(index.byRel.get(CENTER)!, index)).toBe(1);
    // 概念页只被问题页引用，输出一篇都没有
    expect(countOutputCitations(index.byRel.get('concepts/折现率.md')!, index)).toBe(0);
  });
});
