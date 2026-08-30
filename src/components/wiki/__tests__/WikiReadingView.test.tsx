import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import type { WikiAttribution } from '@/services/wiki/pageAttribution';
import { buildWikiIndex, emptyWikiIndex, type WikiIndex, type WikiIndexPorts } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';

// 索引与归属由测试直接喂，不走 store（store 会去碰 Tauri 命令）
const state = vi.hoisted(() => ({
  index: null as unknown as WikiIndex,
  attribution: new Map() as WikiAttribution,
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({
    index: state.index, loading: false, warnings: [], attribution: state.attribution, refresh: vi.fn(),
  }),
}));

const { WikiReadingView } = await import('@/components/wiki/WikiReadingView');

function memoryPorts(files: Record<string, string>, mtimes: Record<string, number> = {}): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({
    relPath: rel, name: rel.split('/').pop()!, isDir: false, mtimeMs: mtimes[rel] ?? null,
  }));
  return { listTree: async () => tree, readFile: async (rel: string) => files[rel] ?? '' };
}

const FILES: Record<string, string> = {
  'questions/利率如何影响估值.md': [
    '---',
    'status: 部分回答',
    'created_at: 2026-08-03',
    'merged_from:',
    '  - 利率与估值',
    'relations:',
    '  related:',
    '    - 折现率',
    '  conflicts_with:',
    '    - 估值只看盈利',
    '---',
    '',
    '正文提到 [[折现率]] 与 [[压根没有的页]]。',
  ].join('\n'),
  'questions/估值只看盈利.md': '---\nstatus: 未解答\n---\n\n无。\n',
  'concepts/折现率.md': '---\ncreated_at: 2026-06-06\n---\n\n概念正文。\n',
  'entities/利率与估值.md': '---\n---\n\n实体正文。\n',
  'sources/某本书.md': '---\nbook_id: bk-1\n---\n\n来源正文。\n',
};

describe('WikiReadingView', () => {
  beforeEach(async () => {
    state.index = await buildWikiIndex(memoryPorts(FILES));
    state.attribution = new Map();
  });

  const open = (rel: string) => {
    const onOpenPage = vi.fn();
    render(<WikiReadingView rel={rel} content={FILES[rel]} onOpenPage={onOpenPage} />);
    return { onOpenPage };
  };

  it('问题页：页头出标题/创建时间/合并自，右栏出状态与相关概念', () => {
    const { onOpenPage } = open('questions/利率如何影响估值.md');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('利率如何影响估值');
    expect(screen.getByText('8月3日创建')).toBeTruthy();
    expect(screen.getByText(/合并自/)).toBeTruthy();
    expect(screen.getByText('部分回答')).toBeTruthy();
    expect(screen.getByText('相关概念')).toBeTruthy();
    expect(screen.getByText('局部关系图')).toBeTruthy();
    // 同名的还有正文里那条链接，这里点右栏的 chip
    fireEvent.click(screen.getAllByTitle('concepts/折现率.md').find(el => el.tagName === 'BUTTON')!);
    expect(onOpenPage).toHaveBeenCalledWith('concepts/折现率.md');
  });

  it('frontmatter 不泄露到正文', () => {
    open('questions/利率如何影响估值.md');
    expect(screen.queryByText(/created_at/)).toBeNull();
    expect(screen.queryByText(/conflicts_with/)).toBeNull();
  });

  it('矛盾提示条按冲突数出现，展开后能跳到冲突页', () => {
    const { onOpenPage } = open('questions/利率如何影响估值.md');
    fireEvent.click(screen.getByText('与 1 个页面存在未裁决冲突'));
    fireEvent.click(screen.getByTitle('questions/估值只看盈利.md'));
    expect(onOpenPage).toHaveBeenCalledWith('questions/估值只看盈利.md');
  });

  it('入链方向的冲突同样出提示条', () => {
    open('questions/估值只看盈利.md');
    expect(screen.getByText('与 1 个页面存在未裁决冲突')).toBeTruthy();
  });

  it('没有冲突的页面不出提示条', () => {
    open('concepts/折现率.md');
    expect(screen.queryByText(/未裁决冲突/)).toBeNull();
  });

  it('正文里的 [[名]]：解析到的可点，悬空的不可点', () => {
    const { onOpenPage } = open('questions/利率如何影响估值.md');
    const link = screen.getAllByText('折现率').find(el => el.tagName === 'A')!;
    fireEvent.click(link);
    expect(onOpenPage).toHaveBeenCalledWith('concepts/折现率.md');
    const dangling = screen.getByText('压根没有的页');
    expect(dangling.tagName).toBe('SPAN');
  });

  it('来源页：出类型标识与书籍关联说明，关系图落在正文之后且不带视角切换', () => {
    open('sources/某本书.md');
    expect(screen.getByText('来源')).toBeTruthy();
    expect(screen.getByText('对应书籍已关联')).toBeTruthy();
    expect(screen.getByText('局部关系图')).toBeTruthy();
    expect(screen.queryByText('文章')).toBeNull();
  });

  it('右栏编辑者行：三态各出各的文案与头像', () => {
    const rel = 'questions/利率如何影响估值.md';
    state.attribution = new Map([[rel, { user: false, ai: true }]]);
    const { unmount } = render(<WikiReadingView rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} />);
    expect(screen.getByText('AI 编辑')).toBeTruthy();
    expect(screen.getByTitle('AI 编辑')).toBeTruthy();
    unmount();

    state.attribution = new Map([[rel, { user: true, ai: false }]]);
    const second = render(<WikiReadingView rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} />);
    expect(screen.getByText('你编辑过')).toBeTruthy();
    second.unmount();

    state.attribution = new Map([[rel, { user: true, ai: true }]]);
    render(<WikiReadingView rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} />);
    expect(screen.getByText('你与 AI 都编辑过')).toBeTruthy();
    expect(screen.getByTitle('你编辑过')).toBeTruthy();
    expect(screen.getByTitle('AI 编辑')).toBeTruthy();
  });

  it('没有归属记录的页面：编辑者行整条不出', () => {
    open('questions/利率如何影响估值.md');
    expect(screen.queryByText(/编辑/)).toBeNull();
  });

  it('页头时间：有 mtime 报更新日，没有才退回创建日', async () => {
    const rel = 'questions/利率如何影响估值.md';
    state.index = await buildWikiIndex(memoryPorts(FILES, { [rel]: new Date(2026, 7, 28, 10, 0).getTime() }));
    render(<WikiReadingView rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} />);
    expect(screen.getByText('8月28日更新')).toBeTruthy();
    expect(screen.queryByText('8月3日创建')).toBeNull();
  });

  it('索引之外的页（CLAUDE.md）退回纯正文', () => {
    state.index = emptyWikiIndex();
    const onOpenPage = vi.fn();
    render(<WikiReadingView rel="CLAUDE.md" content={'---\nx: 1\n---\n\n# 规范正文\n'} onOpenPage={onOpenPage} />);
    expect(screen.getByText('规范正文')).toBeTruthy();
    expect(screen.queryByText(/x: 1/)).toBeNull();
  });
});
