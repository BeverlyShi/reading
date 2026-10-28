/**
 * PhotoLightbox.test.tsx — 大图层：点照片外的空白处关，点照片、翻页按钮不关，从照片上拖出去松手也不关。
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/services/photoService', () => ({ photoUrl: (p: string) => `asset://${p}` }));

const { PhotoLightbox } = await import('../PhotoLightbox');

const photo = (id: string) => ({
  id, albumId: 'alb1', filePath: `/p/${id}.jpg`, thumbPath: null, sourcePath: '', fileName: `${id}.jpg`, sizeBytes: 1,
  width: null, height: null, takenAt: null, lat: null, lng: null, camera: null, liveVideoPath: null, createdAt: 1,
});

const click = (el: Element, downOn: Element = el) => {
  fireEvent.pointerDown(downOn);
  fireEvent.click(el);
};

describe('PhotoLightbox', () => {
  it('点空白处关；点照片、翻页按钮不关；从照片上按下拖到空白松手不关', () => {
    const onClose = vi.fn();
    const onIndexChange = vi.fn();
    render(<PhotoLightbox photos={[photo('a'), photo('b')]} index={0} onIndexChange={onIndexChange} onClose={onClose} />);
    const root = document.body.querySelector('[data-photo-lightbox]')!;
    const img = screen.getByAltText('a.jpg');

    click(img);
    expect(onClose).not.toHaveBeenCalled();

    click(screen.getByRole('button', { name: '下一张' }));
    expect(onIndexChange).toHaveBeenCalledWith(1);
    expect(onClose).not.toHaveBeenCalled();

    click(root, img);
    expect(onClose).not.toHaveBeenCalled();

    click(root);
    expect(onClose).toHaveBeenCalledTimes(1);

    click(img.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
