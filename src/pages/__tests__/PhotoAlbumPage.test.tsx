/**
 * PhotoAlbumPage.test.tsx — 照片集页面：按天分段、缩略图、同一天的视频卡片、大图开关、空状态。
 *
 * photoService 的读库打桩（store 用真的），文档头桩掉（它牵连 wiki 索引与主题归属）。
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { AlbumVideo, Photo } from '@/services/photoService';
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
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (s: unknown) => unknown) => select({ books: state.books }),
}));
vi.mock('@/pages/ReaderPage/components/ReaderDocHead', () => ({
  ReaderDocHead: () => <header data-testid="doc-head" />,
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
});
