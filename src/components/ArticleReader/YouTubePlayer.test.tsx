import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { YouTubePlayer } from './YouTubePlayer';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), openUrl: vi.fn(), isTauri: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: mocks.openUrl }));
vi.mock('@/services/env', () => ({ isTauri: mocks.isTauri }));

describe('YouTubePlayer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isTauri.mockReturnValue(true);
    mocks.openUrl.mockResolvedValue(undefined);
  });

  it('uses the local wrapper in Tauri without exposing the import token', async () => {
    mocks.invoke.mockResolvedValue('http://127.0.0.1:17872/youtube/M7lc1UVf-VE');
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    const frame = await screen.findByTitle('YouTube 视频播放器');
    expect(frame).toHaveAttribute('src', 'http://127.0.0.1:17872/youtube/M7lc1UVf-VE');
    expect(mocks.invoke).toHaveBeenCalledWith('get_youtube_player_url', { videoId: 'M7lc1UVf-VE' });
    fireEvent.click(screen.getByRole('link', { name: '在 YouTube 打开' }));
    expect(mocks.openUrl).toHaveBeenCalledWith('https://www.youtube.com/watch?v=M7lc1UVf-VE');
  });

  it('keeps the source link available when the local service fails', async () => {
    mocks.invoke.mockRejectedValue(new Error('not started'));
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    expect(await screen.findByText('播放器加载失败，文字仍可阅读。')).toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://www.youtube.com/watch?v=M7lc1UVf-VE');
  });

  it('ignores a stale URL response after switching videos and removes the old iframe', async () => {
    let resolveOld!: (value: string) => void;
    mocks.invoke.mockImplementationOnce(() => new Promise<string>(resolve => { resolveOld = resolve; }));
    mocks.invoke.mockResolvedValue('http://127.0.0.1:17872/youtube/abcdefghijk');
    const { rerender, unmount } = render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    rerender(<YouTubePlayer videoId="abcdefghijk" />);
    const frame = await screen.findByTitle('YouTube 视频播放器');
    expect(frame).toHaveAttribute('src', 'http://127.0.0.1:17872/youtube/abcdefghijk');
    resolveOld('http://127.0.0.1:17872/youtube/M7lc1UVf-VE');
    await waitFor(() => expect(frame).toHaveAttribute('src', 'http://127.0.0.1:17872/youtube/abcdefghijk'));
    unmount();
    expect(frame).not.toBeInTheDocument();
  });

  it('uses the official embed in browser previews without calling Tauri', async () => {
    mocks.isTauri.mockReturnValue(false);
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    expect(await screen.findByTitle('YouTube 视频播放器')).toHaveAttribute('src', 'https://www.youtube.com/embed/M7lc1UVf-VE');
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});
