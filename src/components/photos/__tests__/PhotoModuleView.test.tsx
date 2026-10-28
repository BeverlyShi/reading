import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { PhotoModuleAttrs } from '@reading/core/wikiPhotoFence';

const photo = (id: string, createdAt = 1) => ({
  id, albumId: 'alb1', filePath: `/p/${id}.jpg`, thumbPath: null, sourcePath: '', fileName: `${id}.jpg`, sizeBytes: 1,
  width: null, height: null, takenAt: Date.UTC(2026, 9, 20, 4), lat: null, lng: null, camera: null, liveVideoPath: null, createdAt,
});
const state = vi.hoisted(() => ({
  photosByAlbum: {} as Record<string, unknown[]>,
  loadAlbum: vi.fn(async () => {}),
  books: [{ id: 'alb1', title: '京都', format: 'photos' }] as Array<{ id: string; title: string; format: string }>,
  loaded: true,
}));
vi.mock('@/stores/photoStore', () => ({
  usePhotoStore: (sel: (s: typeof state) => unknown) => sel(state),
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: { getState: () => state, subscribe: () => () => {} },
}));
vi.mock('@/services/photoService', () => ({ photoUrl: (p: string) => `asset://${p}` }));

const { PhotoModuleView } = await import('../PhotoModuleView');

const attrs: PhotoModuleAttrs = { version: 1, album: 'alb1', since: 10, photos: ['p1', 'p2', 'gone'], groups: null, keep: [], layout: 'block', width: 100 };

beforeEach(() => {
  vi.useFakeTimers();
  state.books = [{ id: 'alb1', title: '京都', format: 'photos' }];
  state.photosByAlbum = { alb1: [photo('p1'), photo('p2'), photo('p9', 20)] };
});
afterEach(() => { vi.useRealTimers(); });

describe('PhotoModuleView', () => {
  it('单击切换保留；找不到的照片画占位；照片集有新照片可「加进来」；来源行开照片集', async () => {
    const onChange = vi.fn();
    const onOpenAlbum = vi.fn();
    render(<PhotoModuleView attrs={attrs} onChange={onChange} onOpenAlbum={onOpenAlbum} />);
    await act(async () => { await vi.dynamicImportSettled(); });

    expect(screen.getByText('照片已删除')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'p2.jpg' }), { detail: 1 });
    act(() => { vi.advanceTimersByTime(250); });
    expect(onChange).toHaveBeenLastCalledWith({ ...attrs, keep: ['p2'] });

    fireEvent.click(screen.getByRole('button', { name: '加进来' }));
    const added = onChange.mock.calls[onChange.mock.calls.length - 1][0] as PhotoModuleAttrs;
    expect(added.photos).toEqual(['p1', 'p2', 'gone', 'p9']);
    expect(added.since).toBeGreaterThan(10);

    fireEvent.click(screen.getByRole('button', { name: /引用自「京都」/ }));
    expect(onOpenAlbum).toHaveBeenCalledWith('alb1');
  });

  it('有保留时其余变淡；只读时单击开大图、不切保留、不出新照片提示', () => {
    const onChange = vi.fn();
    const { rerender } = render(<PhotoModuleView attrs={{ ...attrs, keep: ['p1'] }} onChange={onChange} />);
    expect(screen.getByRole('button', { name: 'p2.jpg' }).className).toContain('opacity-40');
    expect(screen.getByRole('button', { name: 'p1.jpg' }).className).not.toContain('opacity-40');

    rerender(<PhotoModuleView attrs={attrs} readOnly onChange={onChange} />);
    expect(screen.queryByText('照片集有新照片')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'p1.jpg' }), { detail: 1 });
    act(() => { vi.advanceTimersByTime(250); });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.body.querySelector('[data-photo-lightbox]')).not.toBeNull();
  });
  it('照片集整个删掉后：内存里留着的照片不再显示，每格都是「照片已删除」，来源行写照片集已删除', async () => {
    state.books = [];
    render(<PhotoModuleView attrs={attrs} onChange={vi.fn()} />);
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(screen.queryByRole('button', { name: 'p1.jpg' })).toBeNull();
    expect(screen.getAllByText('照片已删除')).toHaveLength(3);
    expect(screen.queryByText('照片集有新照片')).toBeNull();
  });
});
