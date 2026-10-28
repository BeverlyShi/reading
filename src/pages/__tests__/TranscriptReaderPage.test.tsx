/**
 * TranscriptReaderPage.test.tsx — 音视频原文页能在 jsdom 里验的部分：页头元信息与 AI 转写小标、简介时间点、
 * 按说话人分段、点句跳播（currentTime 被设、play 被调）、播放器收起成迷你播放条、播客下载中状态。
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
  tauri: true,
}));

vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (s: unknown) => unknown) => select({
    books: [state.book],
    saveProgress: vi.fn(async () => {}),
    transcribingIds: new Set<string>(),
    transcribeProgress: {},
    transcribeErrors: {},
    retryTranscription: vi.fn(),
    downloadingIds: state.downloading,
    downloadMedia: state.downloadMedia,
  }),
}));
vi.mock('@/services/env', () => ({ isTauri: () => state.tauri }));
vi.mock('@/platform', () => ({
  invoke: vi.fn(async () => ({ mtimeMs: null })),
  convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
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
  state.tauri = true;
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
});
