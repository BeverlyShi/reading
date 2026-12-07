/**
 * bookStore.transcription.test.ts — 音视频转写的触发口径
 *
 * 覆盖：导入 transcript 书不再自动转写；播客导入后台只下载音频（download_media）；
 * runTranscription 把 force 透传给主进程命令、cleanup 默认读设置、显式 false 时不整理；
 * 后台提取完成 / 失败的提示写明是哪一条，「打开 / 查看」递打开请求；
 * YouTube：导入不下载、先拿字幕（有就不要 Key、不下音频），没字幕才下纯音频走本地转写，要登录时报明白。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock('@/platform', () => ({
  invoke,
  listen: vi.fn(async () => () => {}),
}));
vi.mock('@/services/env', () => ({ isTauri: () => true }));
vi.mock('@/services/bookService', () => ({ importBook: vi.fn() }));
vi.mock('@/services/podcast', () => ({
  resolvePodcastEpisode: vi.fn(async () => ({ audioUrl: 'https://cdn.example.com/ep.mp3' })),
}));
vi.mock('@/services/apiKeyStore', () => ({
  getKeychainKey: vi.fn(async () => 'ds-key'),
  saveKeychainKey: vi.fn(),
}));
vi.mock('@/services/translationService', () => ({ getApiKey: vi.fn(async () => 'deepseek-key') }));
vi.mock('@/services/llm/llmClient', () => ({
  hasDeepseekKey: vi.fn(async () => true),
  chatComplete: vi.fn(async () => ({
    content: JSON.stringify({ sentences: [{ idx: 0, text: '你好。' }], paragraphs: [[0]] }),
  })),
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import * as svc from '@/services/bookService';
import { toast } from 'sonner';
import { useOpenBookRequestStore } from '@/stores/openBookRequestStore';
import { useBookStore } from '../bookStore';

const localBook: Book = {
  id: 'local', filePath: '/a.mp4', title: 'a', author: '', language: '',
  format: 'transcript', createdAt: 1, mediaPath: '/a.mp4',
};
const podcastBook: Book = {
  id: 'pod', filePath: 'https://podcast.example.com/ep/1', title: 'ep', author: '', language: '',
  format: 'transcript', createdAt: 1, mediaPath: undefined, sourceUrl: 'https://podcast.example.com/ep/1',
};

const youTubeBook: Book = {
  id: 'yt', filePath: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: '一个视频', author: '频道', language: '',
  format: 'transcript', createdAt: 1, mediaPath: undefined, sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
};

const commands = () => invoke.mock.calls.map(c => c[0]);
const flush = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'download_media') return { mediaPath: '/cache/pod/audio.mp3' };
    if (cmd === 'transcribe_media') return { segments: [{ idx: 0, beginMs: 0, endMs: 1000, text: '你好' }], cached: false };
    return undefined;
  });
  useBookStore.setState({ books: [], transcribingIds: new Set(), transcribeProgress: {}, transcribeErrors: {} });
});

describe('bookStore 转写触发', () => {
  it('导入本地音视频不再自动转写', async () => {
    vi.mocked(svc.importBook).mockResolvedValueOnce(localBook);
    await useBookStore.getState().importBooks([{ type: 'path', path: '/a.mp4' }]);
    await flush();

    expect(commands()).not.toContain('transcribe_media');
    expect(commands()).not.toContain('transcribe_remote');
    expect(useBookStore.getState().transcribingIds.size).toBe(0);
  });

  it('导入播客：后台调 download_media 下载音频，不转写，并补上 mediaPath', async () => {
    vi.mocked(svc.importBook).mockResolvedValueOnce(podcastBook);
    await useBookStore.getState().importBooks([{ type: 'path', path: podcastBook.filePath }]);
    await flush();

    expect(invoke).toHaveBeenCalledWith('download_media', {
      input: { bookId: 'pod', audioUrl: 'https://cdn.example.com/ep.mp3' },
    });
    expect(commands()).not.toContain('transcribe_remote');
    expect(useBookStore.getState().books.find(b => b.id === 'pod')?.mediaPath).toBe('/cache/pod/audio.mp3');
  });

  it('runTranscription 透传 force，默认按设置整理文字稿', async () => {
    useBookStore.setState({ books: [localBook] });
    await useBookStore.getState().runTranscription(localBook, { force: true });

    expect(invoke).toHaveBeenCalledWith('transcribe_media', {
      input: expect.objectContaining({ bookId: 'local', mediaPath: '/a.mp4', key: 'ds-key', force: true }),
    });
    expect(commands()).toContain('write_transcript_cleanup');
    expect(useBookStore.getState().books[0].transcriptReady).toBe(true);
  });

  it('cleanup: false 不整理；设置关掉时默认也不整理', async () => {
    useBookStore.setState({ books: [localBook] });
    await useBookStore.getState().runTranscription(localBook, { cleanup: false });
    expect(invoke).toHaveBeenCalledWith('transcribe_media', { input: expect.objectContaining({ force: false }) });
    expect(commands()).not.toContain('write_transcript_cleanup');

    invoke.mockClear();
    localStorage.setItem('transcribe.cleanup', 'false');
    await useBookStore.getState().runTranscription(localBook);
    expect(commands()).toContain('transcribe_media');
    expect(commands()).not.toContain('write_transcript_cleanup');
  });

  it('提取完成：提示写明是哪一条，「打开」递打开请求', async () => {
    useBookStore.setState({ books: [{ ...localBook, title: '导游讲解' }] });
    await useBookStore.getState().runTranscription(localBook, { cleanup: false });

    expect(toast.success).toHaveBeenCalledTimes(1);
    const [message, opts] = vi.mocked(toast.success).mock.calls[0] as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe('「导游讲解」文字已提取好');
    expect(opts.action.label).toBe('打开');
    opts.action.onClick();
    expect(useOpenBookRequestStore.getState().request?.bookId).toBe('local');
  });

  it('提取失败：也弹提示，带原因与「查看」', async () => {
    useOpenBookRequestStore.setState({ request: null });
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'transcribe_media') throw new Error('网络断了');
      return undefined;
    });
    useBookStore.setState({ books: [{ ...localBook, title: '导游讲解' }] });
    await useBookStore.getState().runTranscription(localBook, { cleanup: false });

    expect(useBookStore.getState().transcribeErrors.local).toContain('网络断了');
    const [message, opts] = vi.mocked(toast.error).mock.calls[0] as [string, { description: string; action: { label: string; onClick: () => void } }];
    expect(message).toBe('「导游讲解」提取文字失败');
    expect(opts.description).toContain('网络断了');
    opts.action.onClick();
    expect(useOpenBookRequestStore.getState().request?.bookId).toBe('local');
  });
});

describe('bookStore YouTube 转写', () => {
  it('导入 YouTube：不在后台下载任何东西', async () => {
    vi.mocked(svc.importBook).mockResolvedValueOnce(youTubeBook);
    await useBookStore.getState().importBooks([{ type: 'path', path: youTubeBook.filePath }]);
    await flush();
    expect(commands()).not.toContain('download_media');
    expect(commands()).not.toContain('youtube_download_audio');
    await useBookStore.getState().downloadMedia(youTubeBook);
    expect(commands()).toEqual([]);
  });

  it('有字幕：写好就完事，不下音频、不调百炼', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'youtube_subtitles_transcribe') return { found: true, segments: [{ idx: 0, beginMs: 0, endMs: 1000, text: 'hello' }] };
      return undefined;
    });
    useBookStore.setState({ books: [youTubeBook] });
    await useBookStore.getState().runTranscription(youTubeBook, { cleanup: false });

    expect(invoke).toHaveBeenCalledWith('youtube_subtitles_transcribe', {
      input: { bookId: 'yt', videoId: 'dQw4w9WgXcQ', allowChromeLogin: false },
    });
    expect(commands()).not.toContain('youtube_download_audio');
    expect(commands()).not.toContain('transcribe_media');
    expect(commands()).not.toContain('transcribe_remote');
    expect(useBookStore.getState().books[0].transcriptReady).toBe(true);
  });

  it('没有字幕：下纯音频（带借登录的同意），补上 mediaPath，再走本地转写', async () => {
    localStorage.setItem('youtube.chromeLogin', 'granted');
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'youtube_subtitles_transcribe') return { found: false };
      if (cmd === 'youtube_download_audio') return { mediaPath: '/cache/yt/audio.m4a' };
      if (cmd === 'transcribe_media') return { segments: [{ idx: 0, beginMs: 0, endMs: 1000, text: '你好' }], cached: false };
      return undefined;
    });
    useBookStore.setState({ books: [youTubeBook] });
    await useBookStore.getState().runTranscription(youTubeBook, { cleanup: false, force: true });

    expect(invoke).toHaveBeenCalledWith('youtube_download_audio', {
      input: { bookId: 'yt', videoId: 'dQw4w9WgXcQ', allowChromeLogin: true },
    });
    expect(invoke).toHaveBeenCalledWith('transcribe_media', {
      input: expect.objectContaining({ bookId: 'yt', mediaPath: '/cache/yt/audio.m4a', key: 'ds-key', force: true }),
    });
    expect(useBookStore.getState().books[0]).toMatchObject({ mediaPath: '/cache/yt/audio.m4a', transcriptReady: true });
  });

  it('YouTube 要求登录：失败提示说清可以借用 Chrome 里的登录', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'youtube_subtitles_transcribe') throw new Error("Error invoking remote method: Error: [YOUTUBE:login-needed] YouTube asked to sign in.");
      return undefined;
    });
    useBookStore.setState({ books: [youTubeBook] });
    await useBookStore.getState().runTranscription(youTubeBook, { cleanup: false });
    expect(useBookStore.getState().transcribeErrors.yt).toContain('借用你在 Chrome 里已登录的 YouTube 账号');
    expect(commands()).not.toContain('youtube_download_audio');
  });
});
