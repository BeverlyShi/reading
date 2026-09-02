import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';

import { WikiPageShell } from '@/components/wiki/WikiPageShell';
import { buildNameIndex } from '@/services/wiki/pageView';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';

// 关系图会查书名（Tauri）：这里只关心右栏出的是谁，桩掉即可
vi.mock('@/services/bookService', () => ({ getBookDigests: vi.fn().mockResolvedValue([]) }));

function memoryPorts(files: Record<string, string>): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({
    relPath: rel, name: rel.split('/').pop()!, isDir: false,
  }));
  return { listTree: async () => tree, readFile: async (rel: string) => files[rel] ?? '' };
}

const CENTER = '输出/文章.md';
const FILES: Record<string, string> = {
  [CENTER]: '正文引了 [[某个概念]]。',
  'concepts/某个概念.md': '---\n---\n\n内容\n',
};

async function renderShell(sidebar?: () => React.ReactNode) {
  const index: WikiIndex = await buildWikiIndex(memoryPorts(FILES));
  render(
    <WikiPageShell
      page={index.byRel.get(CENTER)!}
      title="文章"
      header={null}
      index={index}
      names={buildNameIndex(index)}
      onOpenPage={vi.fn()}
      onOpenBook={vi.fn()}
      body={() => <div>正文</div>}
      sidebar={sidebar}
    />,
  );
}

describe('WikiPageShell · 右栏', () => {
  const wide = (matches: boolean) => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia;
  };

  const original = window.matchMedia;
  beforeEach(() => wide(false));
  afterEach(() => { window.matchMedia = original; });

  it('默认出局部关系图', async () => {
    await renderShell();
    expect(screen.getByTestId('relation-graph-edges')).toBeTruthy();
  });

  it('给了 sidebar 就整个换掉右栏，关系图不出', async () => {
    await renderShell(() => <div>线索面板</div>);
    expect(screen.queryByTestId('relation-graph-edges')).toBeNull();
    expect(screen.getByText('线索面板')).toBeTruthy();
  });

  it('宽屏（多栏那套版面）同样替换', async () => {
    wide(true);
    await renderShell(() => <div>线索面板</div>);
    expect(screen.queryByTestId('relation-graph-edges')).toBeNull();
    expect(screen.getByText('线索面板')).toBeTruthy();
  });
});
