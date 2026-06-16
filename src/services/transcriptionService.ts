/**
 * transcriptionService.ts — BEV-209/子2（BEV-215）前端编排层。
 *
 * Rust 命令 `transcribe_media` 做重活（抽音频 + 流式 ASR + 写 transcript_segments 原始文本），
 * 本层负责：① 取百炼 Key 并触发；② 把 `transcribe-progress` 事件转交 UI（BEV-216 消费）；
 * ③ 可选 DeepSeek 清洗——**红线①：绝不改动 ASR 句子边界**，校验失败或任一环节出错即回退原始转写。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauri } from './env';
import { appFetch } from './httpClient';
import { getDb } from './db';
import { getApiKey as getDeepSeekKey } from './translationService';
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

/**
 * DeepSeek 清洗：补标点 + 分自然段，写回 clean_text/paragraph。
 * 红线①：返回的句子 idx 集合必须与原集合**完全一致**（数量/顺序未变），否则判为越界、整体回退原始转写。
 */
async function cleanupTranscript(bookId: string, segments: TranscriptSegment[]): Promise<void> {
  if (!segments.length) return;
  const deepseekKey = await getDeepSeekKey().catch(() => '');
  if (!deepseekKey) return; // 无 Key → 跳过清洗，阅读用原始转写

  const numbered = segments.map(s => `${s.idx}: ${s.text}`).join('\n');
  const prompt =
    '下面是语音转写的逐句结果，每行格式为「序号: 文本」。\n' +
    '只做两件事：①为每句补全标点；②把连续的句子归拢成自然段。\n' +
    '严禁合并、拆分、增删或改写句子，序号与句子必须一一对应保持不变。\n' +
    '返回 JSON：{"sentences":[{"idx":0,"text":"补标点后的文本"}...],"paragraphs":[[0,1],[2,3,4]]}' +
    '（paragraphs 为每段包含的句子序号）。\n\n' +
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

  const newTexts = new Map<number, string>();
  for (const x of parsed.sentences ?? []) {
    newTexts.set(Number(x.idx), String(x.text ?? '').trim());
  }
  // 红线①：边界一致性校验
  if (!boundariesPreserved(segments.map(s => s.idx), [...newTexts.keys()])) {
    throw new Error('清洗后句子边界与原文不一致，已回退原始转写');
  }

  const paragraphs: number[][] = Array.isArray(parsed.paragraphs) && parsed.paragraphs.length
    ? parsed.paragraphs
    : [segments.map(s => s.idx)];
  const paraOf = (idx: number) => {
    const i = paragraphs.findIndex(g => Array.isArray(g) && g.includes(idx));
    return i >= 0 ? i : 0;
  };

  const db = await getDb();
  for (const s of segments) {
    await db.execute(
      'UPDATE transcript_segments SET clean_text = ?, paragraph = ? WHERE book_id = ? AND idx = ?',
      [newTexts.get(s.idx) || s.text, paraOf(s.idx), bookId, s.idx],
    );
  }
}
