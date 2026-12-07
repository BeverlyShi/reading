/**
 * TranscriptReaderPage.test.tsx — 音视频原文页能在 jsdom 里验的部分：页头元信息与 AI 转写小标、简介时间点、
 * 按说话人分段、点句跳播（currentTime 被设、play 被调）、播放器收起成迷你播放条、播客下载中状态；
 * YouTube 资料播在线流（不下载、不读本地音频）、流地址放不了时重取一次并接着原来的时间。
 * 波形解码、跟随滚动、sticky 贴顶在 jsdom 里测不了。
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { TranscriptParagraph } from '@/services/transcriptReadService';

const state = vi.hoisted(() => ({
  book: null as unknown as Book,
  downloading: new Set<string>(),
  downloadMedia: vi.fn(async () => {}),
  paragraphs: [] as unknown[],
  intro: '',
  desktop: true,
  transcribeErrors: {} as Record<string, string>,
  retryTranscription: vi.fn(),
}));

// 窄订阅 hook 向本文件 mock 的 store 取数据（见 hooks/data/testing）
vi.mock('@/hooks/data', async () => (await import('@/hooks/data/testing')).fromMockedStores());
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (s: unknown) => unknown) => select({
    books: [state.book],
    saveProgress: vi.fn(async () => {}),
    transcribingIds: new Set<string>(),
    transcribeProgress: {},
    transcribeErrors: state.transcribeErrors,
    retryTranscription: state.retryTranscription,
    downloadingIds: state.downloading,
    downloadMedia: state.downloadMedia,
  }),
}));
vi.mock('@/services/env', () => ({ isDesktop: () => state.desktop }));
vi.mock('@/platform', () => ({
  invoke: vi.fn(async () => ({ mtimeMs: null })),
  localFileUrl: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
  openUrl: vi.fn(async () => {}),
  listen: vi.fn(async () => () => {}),
}));
vi.mock('@/services/contentRawService', () => ({ getContentRawText: async () => state.intro }));
vi.mock('@/services/transcriptReadService', async orig => ({
  ...(await orig<typeof import('@/services/transcriptReadService')>()),
  loadTranscriptParagraphs: async () => state.paragraphs,
  getTranscriptPosition: async () => 0,
  saveTranscriptPosition: async () => {},
}));
vi.mock('@/components/transcript/useWaveformPeaks', () => ({ useWaveformPeaks: () => null }));
vi.mock('@/hooks/useSaveExcerpt', () => ({ useSaveExcerpt: () => vi.fn() }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndexStore: () => null }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: () => null }));

import { invoke } from '@/platform';
import { TranscriptReaderPage } from '../TranscriptReaderPage';

const para = (startMs: number, speakerId: number | null, texts: string[]): TranscriptParagraph => ({
  startMs, endMs: startMs + texts.length * 1000, speakerId,
  sentences: texts.map((text, i) => ({ idx: startMs / 1000 + i, startMs: startMs + i * 1000, endMs: startMs + i * 1000 + 900, text })),
});

beforeEach(() => {
  state.book = {
    id: 'b1', filePath: '/m/talk.mp3', mediaPath: '/m/talk.mp3', title: '一期', author: '', language: '',
    format: 'transcript', createdAt: 1, transcriptReady: true,
  };
  state.downloading = new Set();
  state.downloadMedia.mockClear();
  state.paragraphs = [para(0, 0, ['第一句。', '第二句。']), para(2000, 1, ['换人了。'])];
  state.intro = '';
  state.desktop = true;
  vi.mocked(invoke).mockImplementation(async () => ({ mtimeMs: null }));
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => {});
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('音视频原文页', () => {
  it('页头：标题 + 类型、来源，已转写出「文字稿由 AI 转写」；「文字稿」标题行带「重新提取」；没有文档头横条', async () => {
    const { container } = render(<TranscriptReaderPage bookId="b1" />);
    await screen.findByText('换人了。');
    expect(screen.getByRole('heading', { level: 1, name: '一期' })).toBeTruthy();
    const meta = container.querySelector('[data-transcript-meta]')!;
    expect(meta.textContent).toContain('音频');
    // 文件名和标题不同才写来源
    expect(meta.textContent).toContain('talk.mp3');
    expect(screen.getByText('文字稿由 AI 转写')).toBeTruthy();
    const heading = screen.getByRole('heading', { level: 2, name: '文字稿' });
    expect(within(heading.parentElement!).getByRole('button', { name: '重新提取' })).toBeTruthy();
    expect(container.querySelector('[data-reader-doc-head]')).toBeNull();
  });

  it('本地文件名和标题同名时不重复写来源', async () => {
    state.book = { ...state.book, title: 'talk' };
    const { container } = render(<TranscriptReaderPage bookId="b1" />);
    await screen.findByText('换人了。');
    expect(container.querySelector('[data-transcript-meta]')!.textContent).not.toContain('talk.mp3');
  });

  it('按说话人分段，段首时间点 + 说话人；点一句从那里播', async () => {
    const { container } = render(<TranscriptReaderPage bookId="b1" />);
    await screen.findByText('第二句。');
    expect(container.querySelectorAll('[data-transcript-para]').length).toBe(2);
    expect(screen.getByText('说话人 1')).toBeTruthy();
    expect(screen.getByText('说话人 2')).toBeTruthy();
    const audio = container.querySelector('audio')!;
    fireEvent.click(screen.getByText('第二句。'));
    expect(audio.currentTime).toBe(1);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText('第二句。').className).toContain('bg-foreground/8'));
  });

  it('划选只在文字稿正文里出工具条：选标题、转写进度这些界面文字不出', async () => {
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) });
    }
    const { container } = render(<TranscriptReaderPage bookId="b1" />);
    await screen.findByText('第一句。');
    const scroller = container.querySelector('[data-transcript]')!.parentElement!.parentElement!;
    const select = (el: Element) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      fireEvent.mouseUp(scroller);
    };

    select(screen.getByRole('heading', { level: 1, name: '一期' }));
    expect(screen.queryByRole('button', { name: '摘录' })).toBeNull();

    select(screen.getByText('第一句。'));
    expect(await screen.findByRole('button', { name: '摘录' })).toBeTruthy();

    // 再去选界面文字：工具条收起
    select(screen.getByRole('heading', { level: 2, name: '文字稿' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '摘录' })).toBeNull());
  });

  it('播放器可收起成迷你播放条，标题行里有播放键', async () => {
    const { container } = render(<TranscriptReaderPage bookId="b1" />);
    await screen.findByText('第一句。');
    fireEvent.click(screen.getByRole('button', { name: '收起播放器' }));
    expect(container.querySelector('[data-module-frame]')?.hasAttribute('data-collapsed')).toBe(true);
    const mini = container.querySelector('[data-mini-player]')!;
    expect(mini.querySelector('button[aria-label="播放"]')).toBeTruthy();
    expect(container.querySelector('audio')).toBeTruthy(); // 收起不卸载媒体
  });

  it('简介里的时间点可点，点了跳到那一刻', async () => {
    state.intro = '00:00 开场\n00:02 正题';
    const { container } = render(<TranscriptReaderPage bookId="b1" />);
    await screen.findByText('第一句。');
    const btn = await screen.findByRole('button', { name: '00:02' });
    fireEvent.click(btn);
    expect(container.querySelector('audio')!.currentTime).toBe(2);
  });

  it('播客音频还没下到本地：显示「音频下载中…」并补下', async () => {
    state.book = { ...state.book, mediaPath: undefined, sourceUrl: 'https://radio.example.org/42', transcriptReady: false };
    state.paragraphs = [];
    state.downloading = new Set(['b1']);
    render(<TranscriptReaderPage bookId="b1" />);
    expect(screen.getByText('音频下载中…')).toBeTruthy();
    expect(state.downloadMedia).toHaveBeenCalled();
    await screen.findByText('还没有文字稿');
    expect(screen.queryByText('文字稿由 AI 转写')).toBeNull();
  });

  describe('半截文件与播放错误', () => {
    const TRUNCATION = { declaredMs: 2_773_296, actualMs: 456_366 };

    async function renderWithAudio() {
      const { container } = render(<TranscriptReaderPage bookId="b1" />);
      await screen.findByText('第一句。');
      await waitFor(() => expect(container.querySelector('audio')).toBeTruthy());
      return { container, audio: container.querySelector('audio')! };
    }

    /** 浏览器读到的是文件头写的假时长 46:13 */
    function loadDeclaredDuration(audio: HTMLAudioElement) {
      Object.defineProperty(audio, 'duration', { configurable: true, value: 2773.296 });
      fireEvent.loadedMetadata(audio);
    }

    it('页头按真实时长显示，播放器下面出提醒', async () => {
      vi.mocked(invoke).mockImplementation(async () => ({ mtimeMs: null, truncation: TRUNCATION }));
      const { container, audio } = await renderWithAudio();
      loadDeclaredDuration(audio);
      const meta = container.querySelector('[data-transcript-meta]')!.textContent;
      expect(meta).toContain('7:36');
      expect(meta).not.toContain('46:13');
      expect(screen.getByText('这个文件不完整，只有 7:36 的音频（文件信息写的是 46:13），可能没下载完。')).toBeTruthy();
    });

    it('前进 15 秒不会跳出真实音频', async () => {
      vi.mocked(invoke).mockImplementation(async () => ({ mtimeMs: null, truncation: TRUNCATION }));
      const { audio } = await renderWithAudio();
      loadDeclaredDuration(audio);
      audio.currentTime = 456;
      fireEvent.click(screen.getByRole('button', { name: '前进 15 秒' }));
      expect(audio.currentTime).toBeCloseTo(455.866, 3);
    });

    it('播完时浏览器把时间跳到假总长，界面停在真实结尾', async () => {
      vi.mocked(invoke).mockImplementation(async () => ({ mtimeMs: null, truncation: TRUNCATION }));
      const { audio } = await renderWithAudio();
      loadDeclaredDuration(audio);
      audio.currentTime = 2773.296;
      fireEvent.timeUpdate(audio);
      expect(screen.getByText('7:36 / 7:36')).toBeTruthy();
    });

    it('完整文件不提醒，也不限制跳转', async () => {
      const { audio } = await renderWithAudio();
      loadDeclaredDuration(audio);
      expect(screen.queryByText(/这个文件不完整/)).toBeNull();
      audio.currentTime = 1000;
      fireEvent.click(screen.getByRole('button', { name: '前进 15 秒' }));
      expect(audio.currentTime).toBe(1015);
    });

    it('文件在但放不了：不说「被移动或删除」', async () => {
      const { audio } = await renderWithAudio();
      fireEvent.error(audio);
      expect(await screen.findByText('这个文件播放不了，可能已损坏或没下载完整。文本仍可阅读。')).toBeTruthy();
      expect(screen.queryByText(/被移动或删除/)).toBeNull();
    });

    it('文件真的找不到：提示被移动或删除', async () => {
      vi.mocked(invoke).mockImplementation(async () => { throw new Error('ENOENT'); });
      const { audio } = await renderWithAudio();
      fireEvent.error(audio);
      expect(await screen.findByText(/被移动或删除/)).toBeTruthy();
    });
  });

  describe('YouTube 资料', () => {
    const STREAM = 'https://rr1---sn-x.googlevideo.com/videoplayback?expire=1795209599&itag=18';
    const STREAM2 = 'https://rr2---sn-x.googlevideo.com/videoplayback?expire=1795230000&itag=18';

    beforeEach(() => {
      state.book = {
        id: 'b1', filePath: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: '一个视频', author: '某频道', language: '',
        format: 'transcript', createdAt: 1, transcriptReady: true,
        sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        // 为转写下过的音频：播放不用它
        mediaPath: '/cache/yt/audio.m4a',
      };
      const urls = [STREAM, STREAM2];
      vi.mocked(invoke).mockClear();
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'youtube_stream_tool_ready') return true;
        if (cmd === 'youtube_stream_resolve') return { ok: true, url: urls.shift() ?? STREAM2, quality: '360p', expiresAt: 0, usedLogin: false };
        return { mtimeMs: null };
      });
    });

    it('打开不取流：先摆封面和播放键，不碰网络', async () => {
      const { container } = render(<TranscriptReaderPage bookId="b1" />);
      expect(await screen.findByRole('button', { name: '播放视频' })).toBeTruthy();
      expect(container.querySelector('[data-youtube-poster] img')?.getAttribute('src')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
      expect(container.querySelector('video')).toBeNull();
      expect(vi.mocked(invoke).mock.calls.map(c => c[0])).not.toContain('youtube_stream_resolve');
    });

    it('点文字稿里某一句：开始取流，就绪后跳到那一句接着放', async () => {
      const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
      const { container } = render(<TranscriptReaderPage bookId="b1" />);
      await screen.findByRole('button', { name: '播放视频' });
      const sentence = await waitFor(() => {
        const el = container.querySelector<HTMLElement>('[data-transcript] [data-seek-ms]:not([data-seek-ms="0"])');
        if (!el) throw new Error('no sentence yet');
        return el;
      });
      const at = Number(sentence.getAttribute('data-seek-ms'));
      fireEvent.click(sentence);
      await waitFor(() => expect(container.querySelector('video')?.getAttribute('src')).toBe(STREAM));
      const video = container.querySelector('video')!;
      Object.defineProperty(video, 'duration', { configurable: true, value: 600 });
      fireEvent.loadedMetadata(video);
      expect(video.currentTime).toBe(at / 1000);
      expect(play).toHaveBeenCalled();
      play.mockRestore();
    });

    it('播在线视频流：页头写「视频」，不补下载、不放行本地音频', async () => {
      const { container } = render(<TranscriptReaderPage bookId="b1" />);
      fireEvent.click(await screen.findByRole('button', { name: '播放视频' }));
      await waitFor(() => expect(container.querySelector('video')?.getAttribute('src')).toBe(STREAM));
      expect(container.querySelector('[data-transcript-meta]')!.textContent).toContain('视频');
      expect(container.querySelector('[data-transcript-meta]')!.textContent).toContain('某频道');
      expect(state.downloadMedia).not.toHaveBeenCalled();
      expect(vi.mocked(invoke).mock.calls.map(c => c[0])).not.toContain('allow_media_file');
      expect(vi.mocked(invoke)).toHaveBeenCalledWith('youtube_stream_resolve', { videoId: 'dQw4w9WgXcQ', allowChromeLogin: false });
    });

    it('流地址放不了（过期）：跳过缓存重取一次，接着原来的时间', async () => {
      const { container } = render(<TranscriptReaderPage bookId="b1" />);
      fireEvent.click(await screen.findByRole('button', { name: '播放视频' }));
      await waitFor(() => expect(container.querySelector('video')?.getAttribute('src')).toBe(STREAM));
      const video = container.querySelector('video')!;
      Object.defineProperty(video, 'duration', { configurable: true, value: 600 });
      fireEvent.loadedMetadata(video);
      video.currentTime = 123;
      fireEvent.timeUpdate(video);
      fireEvent.error(video);
      await waitFor(() => expect(container.querySelector('video')?.getAttribute('src')).toBe(STREAM2));
      expect(vi.mocked(invoke)).toHaveBeenCalledWith('youtube_stream_resolve', { videoId: 'dQw4w9WgXcQ', allowChromeLogin: false, fresh: true });
      const next = container.querySelector('video')!;
      Object.defineProperty(next, 'duration', { configurable: true, value: 600 });
      fireEvent.loadedMetadata(next);
      expect(next.currentTime).toBe(123);
      // 重取来的地址马上又放不了：不再重取，报放不了、给重试
      fireEvent.error(next);
      expect(await screen.findByText('视频加载失败，可能是地址过期了，点重试。')).toBeTruthy();
    });

    it('提取文字被要求登录、还没同意借登录：报错里直接给「借用 Chrome 登录并重试」', async () => {
      localStorage.removeItem('youtube.chromeLogin');
      state.paragraphs = [];
      state.transcribeErrors = { b1: 'YouTube 要求登录验证，可以借用你在 Chrome 里已登录的 YouTube 账号。' };
      state.retryTranscription.mockClear();
      try {
        render(<TranscriptReaderPage bookId="b1" />);
        fireEvent.click(await screen.findByRole('button', { name: '借用 Chrome 登录并重试' }));
        expect(localStorage.getItem('youtube.chromeLogin')).toBe('granted');
        expect(state.retryTranscription).toHaveBeenCalledWith('b1');
      } finally {
        state.transcribeErrors = {};
        localStorage.removeItem('youtube.chromeLogin');
      }
    });

    it('要求登录：播放器那块问要不要借 Chrome 登录', async () => {
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === 'youtube_stream_tool_ready') return true;
        if (cmd === 'youtube_stream_resolve') return { ok: false, code: 'login-needed' };
        return { mtimeMs: null };
      });
      render(<TranscriptReaderPage bookId="b1" />);
      fireEvent.click(await screen.findByRole('button', { name: '播放视频' }));
      expect(await screen.findByRole('button', { name: '借用 Chrome 登录播放' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '取消' }));
      expect(await screen.findByText('YouTube 要求登录才能播放。')).toBeTruthy();
    });
  });
});
