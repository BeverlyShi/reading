import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { YouTubePlayer } from './YouTubePlayer';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(), openUrl: vi.fn(), isTauri: vi.fn(), checkEmbeddable: vi.fn(),
  listen: vi.fn(async (_event: string, _handler: (e: { payload: unknown }) => void) => () => {}),
}));
vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  invoke: mocks.invoke,
  openUrl: mocks.openUrl,
  listen: mocks.listen,
}));
vi.mock('@/services/env', () => ({ isTauri: mocks.isTauri }));
vi.mock('@/services/youtubeEmbed', () => ({ checkYouTubeEmbeddable: mocks.checkEmbeddable }));

describe('YouTubePlayer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isTauri.mockReturnValue(true);
    mocks.openUrl.mockResolvedValue(undefined);
    mocks.checkEmbeddable.mockResolvedValue(true);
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
    mocks.invoke.mockImplementation((_cmd: string, args: { videoId: string }) => (
      args.videoId === 'M7lc1UVf-VE'
        ? new Promise<string>(resolve => { resolveOld = resolve; })
        : Promise.resolve('http://127.0.0.1:17872/youtube/abcdefghijk')
    ));
    const { rerender, unmount } = render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    // 探测是异步的：等旧视频真的发出取地址请求，再切走
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));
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

  it('上传者禁止外站播放：不挂 iframe，只给提示与在 YouTube 打开', async () => {
    mocks.checkEmbeddable.mockResolvedValue(false);
    mocks.invoke.mockResolvedValue('http://127.0.0.1:17872/youtube/M7lc1UVf-VE');
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    expect(await screen.findByText('这个视频的上传者不允许在其他网站播放')).toBeInTheDocument();
    expect(screen.queryByTitle('YouTube 视频播放器')).not.toBeInTheDocument();
    expect(mocks.invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('link', { name: '在 YouTube 打开' }));
    expect(mocks.openUrl).toHaveBeenCalledWith('https://www.youtube.com/watch?v=M7lc1UVf-VE');
  });

  it('允许嵌入时照常挂播放器', async () => {
    mocks.checkEmbeddable.mockResolvedValue(true);
    mocks.invoke.mockResolvedValue('http://127.0.0.1:17872/youtube/M7lc1UVf-VE');
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    expect(await screen.findByTitle('YouTube 视频播放器')).toBeInTheDocument();
    expect(screen.queryByText('这个视频的上传者不允许在其他网站播放')).not.toBeInTheDocument();
  });

  it('探不出来（未知）不拦：仍挂播放器', async () => {
    mocks.checkEmbeddable.mockResolvedValue(null);
    mocks.invoke.mockResolvedValue('http://127.0.0.1:17872/youtube/M7lc1UVf-VE');
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    expect(await screen.findByTitle('YouTube 视频播放器')).toBeInTheDocument();
  });

  it('desktop: 「登录 YouTube」打开 app 内登录窗口，登录成功后重新加载播放器', async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => (
      cmd === 'get_youtube_player_url' ? 'http://127.0.0.1:17872/youtube/M7lc1UVf-VE' : true
    ));
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    const frame = await screen.findByTitle('YouTube 视频播放器');
    fireEvent.click(screen.getByRole('button', { name: '登录 YouTube' }));
    expect(mocks.invoke).toHaveBeenCalledWith('youtube_sign_in');

    await waitFor(() => expect(mocks.listen).toHaveBeenCalledWith('youtube-signed-in', expect.any(Function)));
    const handler = mocks.listen.mock.calls[0][1];
    act(() => handler({ payload: { ok: false } }));
    expect(screen.getByTitle('YouTube 视频播放器')).toBe(frame);
    act(() => handler({ payload: { ok: true } }));
    const reloaded = screen.getByTitle('YouTube 视频播放器');
    expect(reloaded).not.toBe(frame);
    expect(reloaded).toHaveAttribute('src', 'http://127.0.0.1:17872/youtube/M7lc1UVf-VE');
  });
});
