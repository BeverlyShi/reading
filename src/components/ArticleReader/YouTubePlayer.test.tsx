import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { YouTubePlayer } from './YouTubePlayer';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), openUrl: vi.fn(), isDesktop: vi.fn(), checkEmbeddable: vi.fn(), listen: vi.fn() }));
vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  invoke: mocks.invoke,
  openUrl: mocks.openUrl,
  listen: mocks.listen,
}));
vi.mock('@/services/env', () => ({ isDesktop: mocks.isDesktop }));
vi.mock('@/services/youtubeEmbed', () => ({ checkYouTubeEmbeddable: mocks.checkEmbeddable }));

describe('YouTubePlayer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isDesktop.mockReturnValue(true);
    mocks.openUrl.mockResolvedValue(undefined);
    mocks.checkEmbeddable.mockResolvedValue(true);
    localStorage.clear();
  });

  it('uses the local wrapper in the desktop app without exposing the import token', async () => {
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

  it('uses the official embed in browser previews without calling the desktop shell', async () => {
    mocks.isDesktop.mockReturnValue(false);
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
});

describe('YouTubePlayer：在 app 里播放', () => {
  const STREAM = 'https://rr1---sn-x.googlevideo.com/videoplayback?expire=1795209599&itag=18';
  let resolveCalls: Array<{ videoId: string; allowChromeLogin: boolean }>;

  function setup(results: unknown[], opts: { toolReady?: boolean } = {}) {
    resolveCalls = [];
    const queue = [...results];
    mocks.invoke.mockImplementation((cmd: string, args: { videoId: string; allowChromeLogin: boolean }) => {
      if (cmd === 'get_youtube_player_url') return Promise.resolve(`http://127.0.0.1:17872/youtube/${args.videoId}`);
      if (cmd === 'youtube_stream_tool_ready') return Promise.resolve(opts.toolReady ?? true);
      if (cmd === 'youtube_stream_resolve') {
        resolveCalls.push(args);
        return Promise.resolve(queue.shift());
      }
      return Promise.reject(new Error(`unexpected ${cmd}`));
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.isDesktop.mockReturnValue(true);
    mocks.openUrl.mockResolvedValue(undefined);
    mocks.checkEmbeddable.mockResolvedValue(true);
  });

  it('嵌入播放器下方给「在 app 里播放」，点了换成自带播放器并记住', async () => {
    setup([{ ok: true, url: STREAM, quality: '360p', expiresAt: 0, usedLogin: false }]);
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    await screen.findByTitle('YouTube 视频播放器');
    fireEvent.click(screen.getByRole('button', { name: '在 app 里播放' }));
    await waitFor(() => expect(document.querySelector('video')).toHaveAttribute('src', STREAM));
    expect(resolveCalls).toEqual([{ videoId: 'M7lc1UVf-VE', allowChromeLogin: false }]);
    expect(screen.getByText(/360p/)).toBeInTheDocument();
    expect(localStorage.getItem('youtube.player')).toBe('native');
  });

  it('上次选了自带播放器：直接取流，不挂嵌入', async () => {
    localStorage.setItem('youtube.player', 'native');
    setup([{ ok: true, url: STREAM, quality: '360p', expiresAt: 0, usedLogin: false }]);
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    await waitFor(() => expect(document.querySelector('video')).toHaveAttribute('src', STREAM));
    expect(document.querySelector('iframe')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '改用 YouTube 播放器' }));
    expect(await screen.findByTitle('YouTube 视频播放器')).toBeInstanceOf(HTMLIFrameElement);
    expect(localStorage.getItem('youtube.player')).toBe('embed');
  });

  it('要求登录：先问用户，同意后带上借登录的许可重取，并记住同意', async () => {
    localStorage.setItem('youtube.player', 'native');
    setup([
      { ok: false, code: 'login-needed' },
      { ok: true, url: STREAM, quality: '360p', expiresAt: 0, usedLogin: true },
    ]);
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    fireEvent.click(await screen.findByRole('button', { name: '借用 Chrome 登录播放' }));
    await waitFor(() => expect(document.querySelector('video')).toHaveAttribute('src', STREAM));
    expect(resolveCalls.map(c => c.allowChromeLogin)).toEqual([false, true]);
    expect(localStorage.getItem('youtube.chromeLogin')).toBe('granted');
  });

  it('不同意借登录：回到嵌入播放器', async () => {
    localStorage.setItem('youtube.player', 'native');
    setup([{ ok: false, code: 'login-needed' }]);
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    fireEvent.click(await screen.findByRole('button', { name: '取消' }));
    expect(await screen.findByTitle('YouTube 视频播放器')).toBeInstanceOf(HTMLIFrameElement);
    expect(localStorage.getItem('youtube.chromeLogin')).toBeNull();
  });

  it('取不到：说清原因，可重试、可去 YouTube', async () => {
    localStorage.setItem('youtube.player', 'native');
    localStorage.setItem('youtube.chromeLogin', 'granted');
    setup([
      { ok: false, code: 'no-login' },
      { ok: true, url: STREAM, quality: null, expiresAt: 0, usedLogin: true },
    ]);
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    expect(await screen.findByText('Chrome 里没有登录 YouTube，先在 Chrome 里登录再重试。')).toBeInTheDocument();
    expect(resolveCalls[0]).toEqual({ videoId: 'M7lc1UVf-VE', allowChromeLogin: true });
    fireEvent.click(screen.getByRole('link', { name: '在 YouTube 打开' }));
    expect(mocks.openUrl).toHaveBeenCalledWith('https://www.youtube.com/watch?v=M7lc1UVf-VE');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(document.querySelector('video')).toHaveAttribute('src', STREAM));
  });

  it('第一次用要先下载播放组件：显示下载进度，之后报阶段', async () => {
    localStorage.setItem('youtube.player', 'native');
    let push!: (payload: unknown) => void;
    const unlisten = vi.fn();
    mocks.listen.mockImplementation((_event: string, handler: (e: { payload: unknown }) => void) => {
      push = payload => handler({ payload });
      return Promise.resolve(unlisten);
    });
    mocks.invoke.mockImplementation((cmd: string) => {
      if (cmd === 'youtube_stream_tool_ready') return Promise.resolve(false);
      if (cmd === 'youtube_stream_tool_progress') return Promise.resolve({ phase: 'download', received: 10 * 1024 * 1024, total: 40 * 1024 * 1024 });
      return new Promise(() => {});
    });
    const { unmount } = render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    expect(await screen.findByText('第一次在 app 里播放，要先下载播放组件')).toBeInTheDocument();
    expect(await screen.findByText('10.0 / 40.0 MB（25%）')).toBeInTheDocument();
    expect(mocks.listen).toHaveBeenCalledWith('youtube-tool-progress', expect.any(Function));
    act(() => push({ phase: 'first-run', received: 1, total: 1 }));
    expect(screen.getByText('正在做首次启动检查，约半分钟…')).toBeInTheDocument();
    unmount();
    expect(unlisten).toHaveBeenCalled();
  });

  it('上传者禁止外站播放：提示卡里也能在 app 里播放', async () => {
    mocks.checkEmbeddable.mockResolvedValue(false);
    setup([{ ok: true, url: STREAM, quality: '360p', expiresAt: 0, usedLogin: false }]);
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    await screen.findByText('这个视频的上传者不允许在其他网站播放');
    fireEvent.click(screen.getByRole('button', { name: '在 app 里播放' }));
    await waitFor(() => expect(document.querySelector('video')).toHaveAttribute('src', STREAM));
  });

  it('浏览器预览没有「在 app 里播放」，也不读偏好', async () => {
    mocks.isDesktop.mockReturnValue(false);
    localStorage.setItem('youtube.player', 'native');
    render(<YouTubePlayer videoId="M7lc1UVf-VE" />);
    expect(await screen.findByTitle('YouTube 视频播放器')).toBeInstanceOf(HTMLIFrameElement);
    expect(screen.queryByRole('button', { name: '在 app 里播放' })).toBeNull();
  });
});
