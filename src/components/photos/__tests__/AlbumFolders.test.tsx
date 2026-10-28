import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { Book } from '@/types/book';
import { usePhotoStore } from '@/stores/photoStore';
import { AlbumFolders } from '../AlbumFolders';

vi.mock('@/services/photoService', () => ({
  albumSummary: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, { count: 0, from: null, to: null, coverThumbs: [] }]))),
  photoUrl: (path: string) => `asset://${path}`,
}));

const album = (id: string, title: string): Book => ({
  id, title, filePath: `photos://${id}`, author: '', language: '', format: 'photos', toc: [], createdAt: 1,
  topicId: null, topicSource: 'ai', firstOpenedAt: null,
});

beforeEach(() => {
  usePhotoStore.setState({
    summaries: {
      a1: { count: 3, from: new Date(2026, 9, 18).getTime(), to: new Date(2026, 9, 22).getTime(), coverThumbs: ['/t/1.jpg', '/t/2.jpg'] },
      a2: { count: 0, from: null, to: null, coverThumbs: [] },
    },
  });
});

function renderFolders(extra: Partial<React.ComponentProps<typeof AlbumFolders>> = {}) {
  const handlers = { onOpen: vi.fn(), onCreate: vi.fn(async () => 'a3' as string | null), onRename: vi.fn(async () => {}) };
  const view = render(<AlbumFolders albums={[album('a1', '京都'), album('a2', '东京')]} {...handlers} {...extra} />);
  return { handlers, view };
}

describe('AlbumFolders', () => {
  it('两个照片集 + 新建卡；纸上贴缩略图，没照片写「还没有照片」', () => {
    const { handlers } = renderFolders();
    const section = screen.getByRole('region', { name: '照片集' });
    expect(within(section).getByRole('button', { name: '京都' })).toBeTruthy();
    expect(within(section).getByRole('button', { name: '东京' })).toBeTruthy();
    expect(within(section).getByRole('button', { name: '新建照片集' })).toBeTruthy();
    expect(screen.getByText('还没有照片')).toBeTruthy();
    const papers = section.querySelectorAll<HTMLElement>('[data-album-id="a1"] .fd-p > span');
    expect(papers).toHaveLength(3);
    expect(papers[0].style.backgroundImage).toContain('asset:///t/1.jpg');
    expect(papers[2].style.backgroundImage).toBe('');
    fireEvent.click(screen.getByRole('button', { name: '京都' }));
    expect(handlers.onOpen).toHaveBeenCalledWith('a1');
  });

  it('⋯ → 改名 → 输入 → Enter 调 onRename；Esc 取消不提交', async () => {
    const { handlers } = renderFolders();
    const card = document.querySelector<HTMLElement>('[data-album-id="a1"]')!;
    fireEvent.click(within(card).getByRole('button', { name: '照片集操作' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: '改名' }));
    const input = await within(card).findByRole('textbox', { name: '改名' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '  京都之旅 ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(handlers.onRename).toHaveBeenCalledTimes(1);
    expect(handlers.onRename).toHaveBeenCalledWith('a1', '京都之旅');
    expect(within(card).queryByRole('textbox')).toBeNull();

    fireEvent.click(within(card).getByRole('button', { name: '照片集操作' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: '改名' }));
    const again = await within(card).findByRole('textbox', { name: '改名' });
    fireEvent.change(again, { target: { value: '别的名字' } });
    fireEvent.keyDown(again, { key: 'Escape' });
    expect(handlers.onRename).toHaveBeenCalledTimes(1);
  });

  it('点新建调 onCreate，新卡进入改名态；freshIds 里的卡带落入动效', async () => {
    const { handlers, view } = renderFolders();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '新建照片集' })); });
    expect(handlers.onCreate).toHaveBeenCalledTimes(1);
    view.rerender(
      <AlbumFolders albums={[album('a3', '新照片集'), album('a1', '京都'), album('a2', '东京')]} freshIds={new Set(['a3'])} {...handlers} />,
    );
    const card = document.querySelector<HTMLElement>('[data-album-id="a3"]')!;
    expect(card.classList.contains('fresh')).toBe(true);
    expect(document.querySelector('[data-album-id="a1"]')!.classList.contains('fresh')).toBe(false);
    const input = within(card).getByRole('textbox', { name: '改名' }) as HTMLInputElement;
    expect(input.value).toBe('新照片集');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(handlers.onRename).not.toHaveBeenCalled();
  });
  it('没有照片集时整块不出（连「新建照片集」也没有）', () => {
    const { container } = render(<AlbumFolders albums={[]} onOpen={vi.fn()} onCreate={vi.fn(async () => null)} onRename={vi.fn(async () => {})} />);
    expect(container.innerHTML).toBe('');
  });

  it('卡片头「查看全部」调 onViewAll；⋯ →「删除」调 onDelete', async () => {
    const onViewAll = vi.fn();
    const onDelete = vi.fn();
    renderFolders({ onViewAll, onDelete });
    fireEvent.click(screen.getByRole('button', { name: '查看全部' }));
    expect(onViewAll).toHaveBeenCalledTimes(1);
    const card = document.querySelector<HTMLElement>('[data-album-id="a2"]')!;
    fireEvent.click(within(card).getByRole('button', { name: '照片集操作' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: '删除' }));
    expect(onDelete).toHaveBeenCalledWith('a2');
  });
  it('有照片的文件夹：⋯ 在名字那一行，右键整张卡开同一个菜单，里面有「删除」', async () => {
    const onDelete = vi.fn();
    renderFolders({ onDelete });
    const card = document.querySelector<HTMLElement>('[data-album-id="a1"]')!;
    // ⋯ 不在文件夹图形（.fd）里，和名字同一行
    const trigger = within(card).getByRole('button', { name: '照片集操作' });
    expect(trigger.closest('.fd')).toBeNull();
    expect(trigger.parentElement?.textContent).toContain('京都');
    fireEvent.contextMenu(card.querySelector('.fd')!);
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: '删除' }));
    expect(onDelete).toHaveBeenCalledWith('a1');
  });
});
