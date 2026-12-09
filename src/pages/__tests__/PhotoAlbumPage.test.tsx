/**
 * PhotoAlbumPage.test.tsx — 照片集页面：按天分段、缩略图、同一天的视频卡片、大图开关、空状态；
 * 多选（圆圈、Shift 区间、整天、Esc、框选）与浮条的删除确认；「导入照片」碰到导入过的照片怎么提示。
 *
 * photoService 的读库打桩（store 用真的），文档头桩掉（它牵连 wiki 索引与主题归属）。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { AlbumVideo, Photo } from '@/services/photoService';
import { scanImportPaths } from '@/services/photoService';
import { usePhotoStore } from '@/stores/photoStore';
import { PhotoAlbumPage } from '../PhotoAlbumPage';

const state = vi.hoisted(() => ({
  photos: [] as Photo[],
  videos: [] as AlbumVideo[],
  books: [] as Book[],
}));

vi.mock('@/services/photoService', () => ({
  listPhotos: vi.fn(async () => state.photos),
  listAlbumVideos: vi.fn(async () => state.videos),
  albumSummary: vi.fn(async () => ({})),
  importPhotos: vi.fn(async () => ({ imported: 0, failed: [] })),
  scanImportPaths: vi.fn(async () => null),
  photoUrl: (path: string) => `asset://${path}`,
}));
vi.mock('@/services/fileService', () => ({ pickImportPaths: vi.fn(async () => ['/src/秋天']) }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
// 窄订阅 hook 向本文件 mock 的 store 取数据（见 hooks/data/testing）
vi.mock('@/hooks/data', async () => (await import('@/hooks/data/testing')).fromMockedStores());
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (s: unknown) => unknown) => select({ books: state.books }),
}));

function book(id: string, title: string, format: Book['format']): Book {
  return { id, filePath: `/x/${id}`, title, author: '', language: '', format, toc: [], createdAt: 0, topicId: null, topicSource: 'ai', firstOpenedAt: null };
}

function photo(id: string, takenAt: number | null): Photo {
  return {
    id, albumId: 'album', filePath: `/data/${id}.jpg`, thumbPath: `/data/${id}.thumb.jpg`, sourcePath: `/src/${id}.jpg`,
    fileName: `${id}.jpg`, sizeBytes: 1, width: 10, height: 10, takenAt, lat: null, lng: null, camera: null,
    liveVideoPath: null, createdAt: 0,
  };
}

const embedded = { onToggleFocus: () => {} };

async function renderPage(onOpenBook = vi.fn()) {
  render(<PhotoAlbumPage bookId="album" embedded={embedded} onOpenBook={onOpenBook} />);
  await act(async () => {});
  return onOpenBook;
}

beforeEach(() => {
  usePhotoStore.setState({ photosByAlbum: {}, videosByAlbum: {}, summaries: {}, importing: {} });
  state.books = [book('album', '秋天出游', 'photos'), book('vid', '湖边视频', 'transcript')];
});
afterEach(() => cleanup());

describe('PhotoAlbumPage', () => {
  function scanned(photoFiles: string[], skips: Array<{ reason: 'duplicate' | 'system'; count: number }>) {
    vi.mocked(scanImportPaths).mockResolvedValueOnce({
      plan: {
        categories: photoFiles.length ? [{ kind: 'photo', count: photoFiles.length, files: photoFiles }] : [],
        skips: skips.map(skip => ({ ...skip, detail: '' })),
        livePairs: [],
      },
    } as unknown as Awaited<ReturnType<typeof scanImportPaths>>);
  }

  it('导入照片：选的全是导入过的照片，直说已在照片集里；部分导入过，说跳过了几张；还夹着别的跳过，照旧说跳过几个文件', async () => {
    state.photos = [];
    state.videos = [];
    await renderPage();
    const importButton = () => screen.getByRole('button', { name: '导入照片' });

    scanned([], [{ reason: 'duplicate', count: 3 }]);
    await act(async () => { fireEvent.click(importButton()); });
    expect(toast).toHaveBeenLastCalledWith('这些照片已经在照片集里了，不用重复导入');

    scanned(['/src/a.jpg'], [{ reason: 'duplicate', count: 2 }]);
    await act(async () => { fireEvent.click(importButton()); });
    expect(toast).toHaveBeenLastCalledWith('2 张照片已在照片集里，已跳过');

    scanned(['/src/a.jpg'], [{ reason: 'duplicate', count: 2 }, { reason: 'system', count: 1 }]);
    await act(async () => { fireEvent.click(importButton()); });
    expect(toast).toHaveBeenLastCalledWith('3 个文件已跳过');
  });

  it('按天分段列缩略图与同一天的视频，点缩略图开大图、Esc 关掉', async () => {
    const day1 = new Date(2026, 9, 18, 10).getTime();
    const day2 = new Date(2026, 9, 20, 9).getTime();
    state.photos = [photo('p1', day1), photo('p2', day1 + 3_600_000), photo('p3', day2)];
    state.videos = [{ albumId: 'album', bookId: 'vid', takenAt: day2 + 60_000 }];
    const onOpenBook = await renderPage();

    expect(screen.getByRole('heading', { name: '秋天出游' })).toBeTruthy();
    const days = document.querySelectorAll('[data-photo-day]');
    expect(days).toHaveLength(2);
    expect(days[0].textContent).toContain('10月18日');
    expect(days[1].textContent).toContain('10月20日');
    expect(document.querySelectorAll('[data-photo-cell]')).toHaveLength(3);

    const videoCard = within(days[1] as HTMLElement).getByRole('button', { name: /湖边视频/ });
    fireEvent.click(videoCard);
    expect(onOpenBook).toHaveBeenCalledWith('vid');

    fireEvent.click(screen.getByRole('button', { name: 'p2.jpg' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('2 / 3');
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    expect(screen.getByRole('dialog').textContent).toContain('3 / 3');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('没有照片也没有视频时出空状态', async () => {
    state.photos = [];
    state.videos = [];
    await renderPage();
    expect(screen.getByText('这个照片集还没有照片')).toBeTruthy();
    expect(document.querySelectorAll('[data-photo-cell]')).toHaveLength(0);
  });

  it('视频原文已删时卡片灰字不可点', async () => {
    state.photos = [];
    state.videos = [{ albumId: 'album', bookId: 'gone', takenAt: null }];
    await renderPage();
    expect(screen.getByText('视频已删除')).toBeTruthy();
    expect(screen.getByText('未知日期')).toBeTruthy();
  });

  describe('多选', () => {
    const day1 = new Date(2026, 9, 18, 10).getTime();
    const day2 = new Date(2026, 9, 20, 9).getTime();

    async function setup() {
      state.photos = [photo('p1', day1), photo('p2', day1 + 1000), photo('p3', day1 + 2000), photo('p4', day2)];
      state.videos = [{ albumId: 'album', bookId: 'vid', takenAt: day2 + 60_000 }];
      await renderPage();
    }
    const circleOf = (key: string) =>
      document.querySelector(`[data-select-key="${key}"] [data-select-circle]`) as HTMLElement;
    const isOn = (key: string) => circleOf(key).getAttribute('aria-pressed') === 'true';
    const bar = () => screen.queryByRole('toolbar', { name: '照片操作' });

    it('点圆圈选中出浮条，有选中时点格子是切换而不开大图', async () => {
      await setup();
      expect(bar()).toBeNull();
      fireEvent.click(circleOf('p1'));
      expect(isOn('p1')).toBe(true);
      expect(bar()).toBeTruthy();
      expect(bar()!.textContent).not.toMatch(/\d/);
      fireEvent.click(screen.getByRole('button', { name: 'p2.jpg' }));
      expect(isOn('p2')).toBe(true);
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(circleOf('p1'));
      fireEvent.click(circleOf('p2'));
      // 浮条有 200ms 退场，播完才卸
      await waitFor(() => expect(bar()).toBeNull());
    });

    it('Shift 点圆圈按页面顺序区间选（视频卡排在当天照片前）', async () => {
      await setup();
      fireEvent.click(circleOf('p2'));
      fireEvent.click(circleOf('p4'), { shiftKey: true });
      expect(['p2', 'p3', 'video:vid', 'p4'].every(isOn)).toBe(true);
      expect(isOn('p1')).toBe(false);
    });

    it('日期行圆圈选整天、部分选中显示 mixed、再点取消整天', async () => {
      await setup();
      const dayCircle = (i: number) =>
        document.querySelectorAll('[data-day-row] [data-select-circle]')[i] as HTMLElement;
      fireEvent.click(circleOf('p1'));
      expect(dayCircle(0).getAttribute('aria-pressed')).toBe('mixed');
      fireEvent.click(dayCircle(0));
      expect(['p1', 'p2', 'p3'].every(isOn)).toBe(true);
      expect(dayCircle(0).getAttribute('aria-pressed')).toBe('true');
      expect(isOn('p4')).toBe(false);
      fireEvent.click(dayCircle(0));
      expect(['p1', 'p2', 'p3'].some(isOn)).toBe(false);
    });

    it('Esc 清空选择', async () => {
      await setup();
      fireEvent.click(circleOf('p1'));
      fireEvent.click(circleOf('p4'));
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(isOn('p1') || isOn('p4')).toBe(false);
      // 浮条有 200ms 退场，播完才卸
      await waitFor(() => expect(bar()).toBeNull());
    });

    it('删除走确认框，确认后调 store 的 deletePhotos（照片与视频分开）', async () => {
      const deletePhotos = vi.fn(async () => {});
      usePhotoStore.setState({ deletePhotos });
      await setup();
      fireEvent.click(circleOf('p1'));
      fireEvent.click(circleOf('video:vid'));
      fireEvent.click(within(bar()!).getByRole('button', { name: /删除/ }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).toContain('删除 1 张照片，并移除 1 个视频的引用？');
      expect(dialog.textContent).toContain('照片已删除');
      expect(deletePhotos).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));
      });
      expect(deletePhotos).toHaveBeenCalledWith({ albumId: 'album', photoIds: ['p1'], videoBookIds: ['vid'] });
      // 浮条有 200ms 退场，播完才卸
      await waitFor(() => expect(bar()).toBeNull());
    });

    it('空白处按下拖动出框，松开后选中与框相交的格子', async () => {
      await setup();
      const rect = (left: number, top: number, w: number, h: number) =>
        ({ left, top, width: w, height: h, right: left + w, bottom: top + h, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
      const cells = ['p1', 'p2', 'p3', 'p4'];
      const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const key = this.dataset.selectKey;
        if (key && cells.includes(key)) return rect(100 * cells.indexOf(key), 50, 90, 90);
        return rect(0, 0, 1000, 1000);
      });
      try {
        const grid = document.querySelector('[data-photo-day]')!.parentElement!;
        fireEvent.pointerDown(grid, { button: 0, isPrimary: true, pointerId: 1, clientX: 50, clientY: 10 });
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 100 });
        expect(document.querySelector('[data-marquee]')).toBeTruthy();
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: 100 });
        expect(document.querySelector('[data-marquee]')).toBeNull();
        expect(isOn('p1')).toBe(true);
        expect(isOn('p2')).toBe(true);
        expect(isOn('p3')).toBe(false);
        // 松开后那一次 click 被吞掉，落点格子不切换
        fireEvent.click(screen.getByRole('button', { name: 'p2.jpg' }));
        expect(isOn('p2')).toBe(true);
        // 空白处单击（没拖动、没修饰键）清空
        fireEvent.pointerDown(grid, { button: 0, isPrimary: true, pointerId: 2, clientX: 900, clientY: 900 });
        fireEvent.pointerUp(window, { pointerId: 2, clientX: 900, clientY: 900 });
        expect(isOn('p1')).toBe(false);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
