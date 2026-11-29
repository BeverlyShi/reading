/**
 * transcribe_media：给一份音视频提取文字（用户自付费，调用即返回）。
 *
 * 覆盖五种结局：书不存在 / 不是音视频（报错）、已转写（时长 + 句数 + 前三句预览，不再转）、
 * 转写中（带阶段、不要重复提交）、没填百炼 Key（明确报错）、已开始转写（时长 + 预估费用 + 服务名）；
 * 以及转写失败的再调就重新开始、force 已转写也重转、cleanup 原样透传、英文界面。
 */

import { describe, it, expect, vi } from 'vitest';

import { bookByPath, transcribeMedia } from '../transcribeMedia.js';
import { McpToolError, type McpStartTranscriptionResult } from '../types.js';
import { book, deps } from './stubs.js';

const books = [
  book({ id: 'pod001aaaa', title: '一期播客', format: 'transcript', transcriptReady: false }),
  book({ id: 'pod002bbbb', title: '转好的播客', format: 'transcript', transcriptReady: true }),
  book({ id: 'art003cccc', title: '一篇文章', format: 'article' }),
  book({ id: 'bv004dddd', title: '一期 B 站视频', format: 'article', sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD' }),
  book({ id: 'yt005eeee', title: 'CMU AI Agents 10', format: 'transcript', transcriptReady: false, sourceUrl: 'https://www.youtube.com/watch?v=nKUBrXFQBUM' }),
];

const segments = [
  { startMs: 0, endMs: 4_000, text: '大家好', speakerId: 0 },
  { startMs: 4_000, endMs: 8_000, text: '欢迎收听', speakerId: 0 },
  { startMs: 8_000, endMs: 12_000, text: '我是嘉宾', speakerId: 1 },
  { startMs: 12_000, endMs: 1_830_000, text: '第四句', speakerId: 1 },
];

function media(patch: Record<string, unknown> = {}) {
  return deps({
    listBooks: async () => books,
    listTranscriptSegments: async () => segments,
    getTranscribeState: async () => 'idle',
    startTranscription: vi.fn(async (): Promise<McpStartTranscriptionResult> => ({ started: true, durationMs: 1_800_000 })),
    ...patch,
  });
}

type Reply = Record<string, unknown>;

describe('transcribe_media', () => {
  it('书不存在 / 不是音视频 → 报错指路，不开跑', async () => {
    const d = media();
    await expect(transcribeMedia({ book_id: 'b_zzzzzz' }, d)).rejects.toThrow(/没有 book_id 为「b_zzzzzz」的资料/);
    await expect(transcribeMedia({ book_id: 'b_art003' }, d)).rejects.toThrow(/不是音视频/);
    await expect(transcribeMedia({}, d)).rejects.toThrow(McpToolError);
    expect(d.startTranscription).not.toHaveBeenCalled();
  });

  it('视频网站导进来的网页记录：说清 app 转写不了、不要自己下载或绕网站验证，直接告诉用户', async () => {
    const d = media();
    const err = (await transcribeMedia({ book_id: 'b_bv004d' }, d).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(McpToolError);
    expect(err.message).toMatch(/从 bilibili\.com 导进来的网页记录/);
    expect(err.message).toMatch(/不要自己去下载音视频[\s\S]*绕过网站的验证/);
    expect(d.startTranscription).not.toHaveBeenCalled();
  });

  it('YouTube 视频是音视频资料：照常开始转写（app 先拿字幕，没有再下音频）', async () => {
    const d = media();
    const result = await transcribeMedia({ book_id: 'b_yt005e' }, d) as Reply;
    expect(result).toMatchObject({ book_id: 'b_yt005e', status: '已开始转写' });
    expect(d.startTranscription).toHaveBeenCalledWith('yt005eeee', expect.objectContaining({ force: false }));
  });

  it('已转写且没传 force → 报时长、句数与前三句，指路读文字稿（不点名工具），不再转', async () => {
    const d = media();
    const result = await transcribeMedia({ book_id: 'b_pod002' }, d) as Reply;
    expect(result).toMatchObject({ book_id: 'b_pod002', status: '已转写', duration: '30:30', sentences: 4 });
    expect(result.preview).toBe('[00:00] 说话人1：大家好\n[00:04] 说话人1：欢迎收听\n\n[00:08] 说话人2：我是嘉宾');
    expect(result.note).toMatch(/直接读它的文字稿/);
    expect(result.note).not.toMatch(/browse_topics|\bls\b/);
    expect(d.startTranscription).not.toHaveBeenCalled();
  });

  it('转写中 → 带当前阶段、说不要重复提交，不再开跑', async () => {
    const d = media({
      getTranscribeState: async () => 'transcribing',
      getTranscribeProgress: async () => '识别中 3/10',
    });
    const result = await transcribeMedia({ book_id: 'b_pod001' }, d) as Reply;
    expect(result).toMatchObject({ status: '转写中', stage: '识别中 3/10' });
    expect(result.note).toMatch(/不要重复提交/);
    expect(d.startTranscription).not.toHaveBeenCalled();
  });

  it('没填百炼 Key → 明确报错，请用户去设置里填、别重试', async () => {
    const d = media({ startTranscription: async () => ({ started: false, reason: 'missing_key' }) });
    await expect(transcribeMedia({ book_id: 'b_pod001' }, d)).rejects.toThrow(/还没填百炼 API Key.*设置里填.*不要反复重试/);
  });

  it('开跑 → 立即返回「已开始转写」，带时长、预估费用与服务名；cleanup / force 原样透传', async () => {
    const d = media();
    const result = await transcribeMedia({ book_id: 'b_pod001', cleanup: false }, d) as Reply;
    expect(result).toMatchObject({
      status: '已开始转写',
      duration: '30:00',
      estimated_cost: '约 ¥0.1',
      service: '阿里云百炼 · Qwen-Audio 3.1',
    });
    expect(result.note).toMatch(/几分钟后/);
    expect(d.startTranscription).toHaveBeenCalledWith('pod001aaaa', { cleanup: false, force: false });
  });

  it('时长不知道 → 按每小时单价说；转写失败过的再调就重新开始；force 时已转写的也重转', async () => {
    const start = vi.fn(async (): Promise<McpStartTranscriptionResult> => ({ started: true }));
    const failed = await transcribeMedia({ book_id: 'b_pod001' }, media({
      getTranscribeState: async () => 'failed',
      startTranscription: start,
    })) as Reply;
    expect(failed.status).toBe('已开始转写');
    expect(failed.estimated_cost).toBe('时长未知，按每小时约 ¥0.1 计');
    expect(failed).not.toHaveProperty('duration');
    expect(start).toHaveBeenCalledWith('pod001aaaa', { force: false });

    await transcribeMedia({ book_id: 'pod002bbbb', force: true }, media({ startTranscription: start }));
    expect(start).toHaveBeenLastCalledWith('pod002bbbb', { force: true });
  });

  it('开跑那一刻撞上已在跑 → 按转写中答；宿主没有开转写的能力 → 让用户开 app', async () => {
    const busy = await transcribeMedia({ book_id: 'b_pod001' }, media({
      startTranscription: async () => ({ started: false, reason: 'already_running' }),
    })) as Reply;
    expect(busy.status).toBe('转写中');

    await expect(transcribeMedia({ book_id: 'b_pod001' }, media({ startTranscription: undefined })))
      .rejects.toThrow(/打开深读 app/);
  });

  it('英文界面：状态、费用、服务名都说英文，说话人写 Speaker N', async () => {
    const en = { uiLanguage: async () => 'en' as const };
    const started = await transcribeMedia({ book_id: 'b_pod001' }, media(en)) as Reply;
    expect(started).toMatchObject({
      status: 'Transcription started', estimated_cost: 'about ¥0.1', service: 'Alibaba Model Studio · Qwen-Audio 3.1',
    });
    const ready = await transcribeMedia({ book_id: 'b_pod002' }, media(en)) as Reply;
    expect(ready.status).toBe('Transcribed');
    expect(String(ready.preview)).toMatch(/^\[00:00\] Speaker 1: 大家好/);
    await expect(transcribeMedia({ book_id: 'b_pod001' }, media({
      ...en, startTranscription: async () => ({ started: false, reason: 'missing_key' }),
    }))).rejects.toThrow(/API key/);
  });
});

describe('transcribe_media · 按路径找文件', () => {
  const located = [
    book({ id: 'pod001aaaa', title: '第265期', format: 'transcript', transcriptReady: false, relPath: '播客/第265期.md' }),
    book({ id: 'art003cccc', title: '一篇文章', format: 'article', relPath: '播客/一篇文章.md' }),
  ];
  const run = () => deps({
    listBooks: async () => located,
    getTranscribeState: async () => 'idle',
    startTranscription: vi.fn(async (): Promise<McpStartTranscriptionResult> => ({ started: true, durationMs: 60_000 })),
  });

  it('bookByPath：relPath 原样、音视频文件认同名转写稿、wiki 根下的绝对路径认结尾', () => {
    expect(bookByPath('播客/第265期.md', located)?.id).toBe('pod001aaaa');
    expect(bookByPath('播客/第265期.mp3', located)?.id).toBe('pod001aaaa');
    expect(bookByPath('/Users/me/wiki/播客/第265期.mp3', located)?.id).toBe('pod001aaaa');
    expect(bookByPath('别处/第265期.mp3', located)).toBeNull();
  });

  it('传 path 就能开跑，返回带文字稿路径；path 找不到又没给 book_id → 报错指路（不点名工具）', async () => {
    const d = run();
    const result = await transcribeMedia({ path: '播客/第265期.mp3' }, d) as Reply;
    expect(result).toMatchObject({ book_id: 'b_pod001', path: '播客/第265期.md', status: '已开始转写' });
    expect(result.note).toMatch(/读它的文字稿（path）/);
    expect(result.note).not.toMatch(/browse_topics/);
    expect(d.startTranscription).toHaveBeenCalledWith('pod001aaaa', { force: false });
    const missing = await transcribeMedia({ path: '播客/没有.mp3' }, d).catch((e: Error) => e.message);
    expect(missing).toMatch(/没有路径为「播客\/没有\.mp3」的资料[\s\S]*文件名原样抄过来/);
    expect(missing).not.toMatch(/\bls\b|browse_topics/);
    await expect(transcribeMedia({}, d)).rejects.toThrow(/path 或 book_id/);
  });

  it('path 找不到但给了 book_id → 按 book_id', async () => {
    const result = await transcribeMedia({ path: '错的.mp3', book_id: 'b_pod001' }, run()) as Reply;
    expect(result).toMatchObject({ book_id: 'b_pod001' });
  });
});
