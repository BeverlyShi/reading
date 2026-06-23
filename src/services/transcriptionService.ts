/**
 * transcriptionService.ts — 转写前端编排层。
 *
 * Rust 命令 `transcribe_media` 做重活（抽音频 + 上传百炼临时存储 + 录音文件识别异步 API
 * 带 diarization + 写 transcript_segments 原始文本与 speaker_id，BEV-258），
 * 本层负责：① 取百炼 Key 并触发；② 把 `transcribe-progress` 事件转交 UI（BEV-216 消费）；
 * ③ 可选 DeepSeek 清洗——**红线①：绝不改动 ASR 句子边界**，校验失败或任一环节出错即回退原始转写。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauri } from './env';
import { appFetch } from './httpClient';
import { getDb } from './db';
import { getApiKey as getDeepSeekKey } from './translationService';
import { resolvePodcastEpisode } from './podcast';
import type { Book } from '@/types/book';

const DASHSCOPE_PROVIDER = 'dashscope';

export async function getDashscopeKey(): Promise<string> {
  if (!isTauri()) return '';
  return (await invoke<string>('get_api_key', { provider: DASHSCOPE_PROVIDER })) ?? '';
}

export async function saveDashscopeKey(key: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('set_api_key', { provider: DASHSCOPE_PROVIDER, key });
}

export interface TranscribeProgress {
  phase: 'extract' | 'cache_hit' | 'chunked' | 'asr' | 'asr_sentence' | 'writing' | 'done' | string;
  [k: string]: unknown;
}

export interface TranscriptSegment {
  idx: number;
  beginMs: number;
  endMs: number;
  text: string;
}

/**
 * 红线①：清洗后必须与原文「句子边界数量/顺序未变」——即返回的 idx 集合与原 idx 集合**完全相同**。
 * 任何增删/合并/拆分都会改变集合 → 返回 false → 调用方回退原始转写。
 */
export function boundariesPreserved(origIdx: number[], returnedIdx: number[]): boolean {
  if (origIdx.length !== returnedIdx.length) return false;
  const ret = new Set(returnedIdx);
  if (ret.size !== origIdx.length) return false; // 返回有重复 idx
  return origIdx.every(i => ret.has(i));
}

/**
 * 触发一本 transcript book 的转写。命令返回时 Rust 已把原始逐句写入 transcript_segments；
 * 随后本层做可选清洗（写回 clean_text/paragraph）。无百炼 Key 时抛错由调用方提示。
 */
export async function startTranscription(
  book: Book,
  onProgress?: (p: TranscribeProgress) => void,
): Promise<void> {
  if (!isTauri()) return;
  if (book.format !== 'transcript' || !book.mediaPath) return;

  const key = await getDashscopeKey();
  if (!key) throw new Error('未配置阿里云百炼 API Key，请在设置中填写');

  let unlisten: UnlistenFn | undefined;
  if (onProgress) {
    unlisten = await listen<TranscribeProgress>('transcribe-progress', e => {
      const p = e.payload as TranscribeProgress & { bookId?: string };
      // 事件是全局广播；只透传本书的（cache_hit/done 等不带 bookId 的阶段一并放行）
      if (!p.bookId || p.bookId === book.id) onProgress(p);
    });
  }
  try {
    const segments = await invoke<TranscriptSegment[]>('transcribe_media', {
      input: { bookId: book.id, mediaPath: book.mediaPath, key },
    });
    // 清洗是锦上添花——失败绝不能拖垮已转好的结果
    await cleanupTranscript(book.id, segments).catch(err =>
      console.warn('[transcription] 清洗跳过，沿用原始转写：', err),
    );
  } finally {
    unlisten?.();
  }
}

/** Rust transcribe_remote 的返回（camelCase 对应 RemoteTranscribeOutput）。 */
interface RemoteTranscribeResult {
  segments: TranscriptSegment[];
  mediaPath: string;
}

/**
 * 触发一期播客的转写（BEV-250 远端链路）。与本地文件（startTranscription）的差异：
 *  ① 音频在远端——先从 source_url **重新解析**出音频直链（音频 URL 不入库，source_url 为锚点）；
 *  ② 调 Rust transcribe_remote：下载音频 + paraformer-v2 录音文件识别异步 API（带说话人分离）；
 *  ③ 下载得到的本地路径回写 books.media_path（供点句跳播），并回调上层更新内存。
 * 清洗（红线①）与本地链路复用同一套 cleanupTranscript。
 */
export async function startPodcastTranscription(
  book: Book,
  onProgress?: (p: TranscribeProgress) => void,
  onMediaPath?: (path: string) => void,
): Promise<void> {
  if (!isTauri()) return;
  if (book.format !== 'transcript') return;
  const url = book.sourceUrl;
  if (!url) throw new Error('该播客缺少来源链接，无法转写');

  const key = await getDashscopeKey();
  if (!key) throw new Error('未配置阿里云百炼 API Key，请在设置中填写');

  // 重新解析音频直链（适配器联网，~1 次请求）——音频 URL 不入库，保证可重试 / 结构变更自愈
  const episode = await resolvePodcastEpisode(url);

  let unlisten: UnlistenFn | undefined;
  if (onProgress) {
    unlisten = await listen<TranscribeProgress>('transcribe-progress', e => {
      const p = e.payload as TranscribeProgress & { bookId?: string };
      if (!p.bookId || p.bookId === book.id) onProgress(p);
    });
  }
  try {
    const result = await invoke<RemoteTranscribeResult>('transcribe_remote', {
      input: { bookId: book.id, audioUrl: episode.audioUrl, key },
    });
    // 下载到本地的音频路径回写 media_path（供点句跳播 / 离线）
    if (result.mediaPath) {
      await getDb()
        .then(db => db.execute('UPDATE books SET media_path = ? WHERE id = ?', [result.mediaPath, book.id]))
        .catch(err => console.warn('[podcast] 回写 media_path 失败：', err));
      onMediaPath?.(result.mediaPath);
    }
    // 清洗是锦上添花——失败绝不能拖垮已转好的结果
    await cleanupTranscript(book.id, result.segments).catch(err =>
      console.warn('[podcast] 清洗跳过，沿用原始转写：', err),
    );
  } finally {
    unlisten?.();
  }
}

/** 每批清洗的句子数。长转写按此分批送 DeepSeek，避免单请求过长 → 模型漏句 → 整篇清洗静默失效。 */
const CLEANUP_BATCH_SIZE = 100;

/** 一批清洗的归一化结果（已做完红线①校验：失败批 cleanText=原文、groups=整批一段）。 */
export interface NormalizedBatch {
  /** 本批句子的原始 idx（顺序） */
  idxs: number[];
  /** idx → 文本（采纳清洗时为清洗后，否则为原文） */
  cleanText: Record<number, string>;
  /** 段落分组（每组为 idx 列表）；回退批为 [idxs]（整批归一段） */
  groups: number[][];
}

/** 写库用的单句更新（与 Rust write_transcript_cleanup 的 CleanupUpdate 对应，camelCase）。 */
export interface CleanupUpdate {
  idx: number;
  cleanText: string;
  paragraph: number;
}

/**
 * 纯函数：把分批清洗结果拼成全库 UPDATE 列表。**段号跨批累加**保持全局单调，
 * 每批至少占一个段号，避免相邻批重号。可单测。
 */
export function assembleCleanup(batches: NormalizedBatch[]): CleanupUpdate[] {
  const updates: CleanupUpdate[] = [];
  let paraBase = 0;
  for (const b of batches) {
    const paraOf = new Map<number, number>();
    let count = 0;
    b.groups.forEach((g, gi) => {
      if (!Array.isArray(g) || !g.length) return;
      for (const idx of g) paraOf.set(Number(idx), paraBase + gi);
      count = Math.max(count, gi + 1);
    });
    for (const idx of b.idxs) {
      updates.push({
        idx,
        cleanText: b.cleanText[idx] ?? '',
        paragraph: paraOf.get(idx) ?? paraBase, // 漏在分组外的句子 → 归本批第一段
      });
    }
    paraBase += Math.max(count, 1); // 至少占一个段号，下一批接续不重号
  }
  return updates;
}

/** 调 DeepSeek 清洗一批：补标点 + 分自然段。返回逐句文本与段落分组（含红线①所需的 idx 集合）。 */
async function cleanupBatch(
  slice: TranscriptSegment[],
  deepseekKey: string,
): Promise<{ cleaned: Map<number, string>; paragraphs: number[][] }> {
  const numbered = slice.map(s => `${s.idx}: ${s.text}`).join('\n');
  const prompt =
    '下面是语音转写的逐句结果，每行格式为「序号: 文本」。\n' +
    '只做两件事：①为每句补全标点；②把连续的句子归拢成自然段。\n' +
    '严禁合并、拆分、增删或改写句子，序号与句子必须一一对应保持不变。\n' +
    '返回 JSON：{"sentences":[{"idx":0,"text":"补标点后的文本"}...],"paragraphs":[[0,1],[2,3,4]]}' +
    '（paragraphs 为每段包含的句子序号，序号沿用上面给出的原序号）。\n\n' +
    numbered;

  const resp = await appFetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deepseekKey}` },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0,
      response_format: { type: 'json_object' },
    }),
  });
  if (!resp.ok) throw new Error(`DeepSeek HTTP ${resp.status}`);
  const data = await resp.json();
  const parsed = JSON.parse(data.choices?.[0]?.message?.content ?? '{}');

  const cleaned = new Map<number, string>();
  for (const x of parsed.sentences ?? []) {
    cleaned.set(Number(x.idx), String(x.text ?? '').trim());
  }
  const paragraphs: number[][] = Array.isArray(parsed.paragraphs) ? parsed.paragraphs : [];
  return { cleaned, paragraphs };
}

/**
 * DeepSeek 清洗：补标点 + 分自然段，**分批**送、**逐批**校验红线①，再一笔事务回写。
 * 红线①：每批返回的句子 idx 集合须与本批原集合**完全一致**；某批不一致/出错 → 仅该批回退原文，不连累全篇。
 */
async function cleanupTranscript(bookId: string, segments: TranscriptSegment[]): Promise<void> {
  if (!segments.length) return;
  const deepseekKey = await getDeepSeekKey().catch(() => '');
  if (!deepseekKey) return; // 无 Key → 跳过清洗，阅读用原始转写

  const batches: NormalizedBatch[] = [];
  for (let i = 0; i < segments.length; i += CLEANUP_BATCH_SIZE) {
    const slice = segments.slice(i, i + CLEANUP_BATCH_SIZE);
    const idxs = slice.map(s => s.idx);
    const fallback: Record<number, string> = {};
    for (const s of slice) fallback[s.idx] = s.text;
    try {
      const { cleaned, paragraphs } = await cleanupBatch(slice, deepseekKey);
      // 红线①：本批边界守恒才采纳清洗，否则整批回退原文
      if (boundariesPreserved(idxs, [...cleaned.keys()])) {
        const cleanText: Record<number, string> = {};
        for (const idx of idxs) cleanText[idx] = cleaned.get(idx) || fallback[idx];
        batches.push({ idxs, cleanText, groups: paragraphs.length ? paragraphs : [idxs] });
      } else {
        batches.push({ idxs, cleanText: fallback, groups: [idxs] });
      }
    } catch (err) {
      console.warn('[transcription] 批清洗失败，本批回退原文：', err);
      batches.push({ idxs, cleanText: fallback, groups: [idxs] });
    }
  }

  const updates = assembleCleanup(batches);
  // 一笔事务批量回写 clean_text/paragraph（Rust，取代逐句无事务 UPDATE）
  await invoke('write_transcript_cleanup', { bookId, updates });
}
