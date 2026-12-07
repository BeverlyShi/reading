/**
 * transcribe — 音视频转写的共享配置与纯函数（主进程、界面、core 共用，不碰 node 内置模块）。
 *
 * 转写服务：阿里云百炼录音文件识别异步 API（qwen-audio-3.x filetrans）。模型名、展示名、预估单价都在这里，
 * 换模型只改这一处；主进程据此组提交参数与缓存指纹，界面据此出确认框的服务名与预估费用。
 */

export const TRANSCRIBE_PROVIDER = 'dashscope';
export const TRANSCRIBE_MODEL = 'qwen-audio-3.1-asr-flash-filetrans';
export const TRANSCRIBE_SERVICE_LABEL = {
  zh: '阿里云百炼 · Qwen-Audio 3.1',
  en: 'Alibaba Model Studio · Qwen-Audio 3.1',
} as const;
/** 预估费用的保守单价（元 / 小时），只用来在确认框里报「预计不到 ¥X」 */
export const TRANSCRIBE_EST_CNY_PER_HOUR = 0.1;
/** 说话人分离的建议上限：超过就不开 */
export const DIARIZATION_MAX_MS = 2 * 3600 * 1000;

/** 超过两小时关掉说话人分离时，主进程在 asr 进度事件里带的 note */
export const NOTE_NO_DIARIZATION_OVER_2H = 'no_diarization_over_2h';

export interface AsrParameters {
  diarization_enabled: boolean;
  language_hints: string[];
}

/**
 * 提交任务的 parameters：只发官方认的字段，且对象必须存在（qwen-audio-3.x 没有 parameters 会识别失败）。
 * 时长已知且超过 DIARIZATION_MAX_MS 时不开说话人分离；时长未知照开。
 */
export function buildAsrParameters(durationMs?: number | null): { parameters: AsrParameters; diarizationSkipped: boolean } {
  const over = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > DIARIZATION_MAX_MS;
  return {
    parameters: { diarization_enabled: !over, language_hints: ['zh', 'en'] },
    diarizationSkipped: over,
  };
}

/** 缓存指纹的原始串（调用方再做哈希）：拼上模型名，换模型后旧缓存不再命中 */
export function fingerprintSource(base: string, model: string = TRANSCRIBE_MODEL): string {
  return `${model}|${base}`;
}

/** 缓存文件是否能用：必须有句子，且是同一个模型转出来的 */
export function cacheUsable(cache: unknown, model: string = TRANSCRIBE_MODEL): boolean {
  if (!cache || typeof cache !== 'object') return false;
  const c = cache as { model?: unknown; segments?: unknown };
  return c.model === model && Array.isArray(c.segments) && c.segments.length > 0;
}

/** macOS `afinfo` 输出里的「estimated duration: 123.456 sec」→ 毫秒；读不到返回 null */
export function parseAfinfoDuration(stdout: string): number | null {
  const m = /estimated duration:\s*([\d.]+)\s*sec/i.exec(stdout);
  if (!m) return null;
  const sec = Number(m[1]);
  return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : null;
}

export interface TranscribeSegment {
  idx: number;
  beginMs: number;
  endMs: number;
  text: string;
  speakerId?: number | null;
}

/** 解析 transcription_url 下载的结果 JSON：transcripts[].sentences[]；speaker_id 缺失记 null，words 忽略 */
export function parseTranscriptionResult(v: unknown): TranscribeSegment[] {
  const out: TranscribeSegment[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const transcripts = (v as any)?.transcripts;
  if (!Array.isArray(transcripts)) return out;
  for (const t of transcripts) {
    const sentences = t?.sentences;
    if (!Array.isArray(sentences)) continue;
    for (const s of sentences) {
      const text = String(s?.text ?? '').trim();
      if (!text) continue;
      out.push({
        idx: out.length,
        beginMs: Number(s.begin_time ?? 0),
        endMs: Number(s.end_time ?? 0),
        text,
        speakerId: typeof s.speaker_id === 'number' ? s.speaker_id : null,
      });
    }
  }
  return out;
}

/** 音频文件不完整：文件头写的时长 vs 文件里实际有的音频时长（毫秒） */
export interface MediaTruncation {
  declaredMs: number;
  actualMs: number;
}

/** 实际字节不到声明的这个比例才算不完整（文件尾标签、编码器的统计误差都在这之内） */
const TRUNCATED_BYTES_RATIO = 0.98;
/** 缺得比这还短不提示：很短的音频里几百字节的统计差异不算缺内容 */
const TRUNCATED_MIN_GAP_MS = 3000;
const MP3_SAMPLE_RATES: Record<number, number[]> = {
  3: [44100, 48000, 32000], // MPEG1
  2: [22050, 24000, 16000], // MPEG2
  0: [11025, 12000, 8000], // MPEG2.5
};

/** MP3 开头 ID3v2 标签占的字节数（封面图常放这里）；没有标签返回 0。head 至少 10 字节 */
export function id3v2TagSize(head: Uint8Array): number {
  if (head.length < 10 || head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return 0;
  const size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
  const footer = head[5] & 0x10 ? 10 : 0;
  return 10 + size + footer;
}

/**
 * 判断 MP3 是不是半截文件：第一帧的 Xing/Info 标签记着全曲帧数和字节数，和文件里实际的音频字节比。
 * 没有这个标签的 MP3 无从判断，返回 null（这种文件浏览器按文件大小估时长，也不会跳到数据之外）。
 *
 * @param audio ID3 标签之后的开头若干字节（够装下第一帧即可）
 * @param audioBytes ID3 标签之后到文件末尾的总字节数
 */
export function detectMp3Truncation(audio: Uint8Array, audioBytes: number): MediaTruncation | null {
  for (let i = 0; i + 4 <= audio.length; i++) {
    if (audio[i] !== 0xff || (audio[i + 1] & 0xe0) !== 0xe0) continue;
    const version = (audio[i + 1] >> 3) & 3;
    const layer = (audio[i + 1] >> 1) & 3;
    const bitrate = audio[i + 2] >> 4;
    const rateIndex = (audio[i + 2] >> 2) & 3;
    if (version === 1 || layer !== 1 || bitrate === 0 || bitrate === 15 || rateIndex === 3) continue;
    return truncationFromInfoTag(audio, i, audioBytes - i, version, rateIndex);
  }
  return null;
}

function truncationFromInfoTag(
  audio: Uint8Array,
  frameStart: number,
  actualBytes: number,
  version: number,
  rateIndex: number,
): MediaTruncation | null {
  const isMpeg1 = version === 3;
  const mono = ((audio[frameStart + 3] >> 6) & 3) === 3;
  const tagAt = frameStart + (isMpeg1 ? (mono ? 21 : 36) : (mono ? 13 : 21));
  if (tagAt + 16 > audio.length) return null;
  const tag = String.fromCharCode(audio[tagAt], audio[tagAt + 1], audio[tagAt + 2], audio[tagAt + 3]);
  if (tag !== 'Xing' && tag !== 'Info') return null;
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  const flags = view.getUint32(tagAt + 4);
  // 帧数和字节数都要有，比较才成立（第 0、1 位）
  if ((flags & 3) !== 3) return null;
  const frames = view.getUint32(tagAt + 8);
  const declaredBytes = view.getUint32(tagAt + 12);
  if (frames === 0 || declaredBytes === 0 || actualBytes >= declaredBytes * TRUNCATED_BYTES_RATIO) return null;
  const samplesPerFrame = isMpeg1 ? 1152 : 576;
  const declaredMs = Math.round((frames * samplesPerFrame * 1000) / MP3_SAMPLE_RATES[version][rateIndex]);
  const actualMs = Math.round((declaredMs * actualBytes) / declaredBytes);
  return declaredMs - actualMs < TRUNCATED_MIN_GAP_MS ? null : { declaredMs, actualMs };
}

/** 确认框的预估费用（元）：max(0.1, ceil(小时 × 单价 × 10) / 10) */
export function estimateCostCny(durationMs: number): number {
  const hours = durationMs / 3_600_000;
  // 先抹掉浮点误差（3h × 0.1 × 10 = 3.0000000000000004）再向上取整
  const tenths = Math.ceil(Number((hours * TRANSCRIBE_EST_CNY_PER_HOUR * 10).toFixed(6)));
  return Math.max(0.1, tenths / 10);
}

export type UsageSummary = { kind: 'duration'; minutes: number } | { kind: 'tokens'; tokens: number } | null;

/** 查询返回里的 usage 字段不固定：有时长（秒）报分钟，有 token 报 token 数，都没有返回 null */
export function summarizeUsage(usage: unknown): UsageSummary {
  if (!usage || typeof usage !== 'object') return null;
  const u = usage as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const sec = num(u.duration) ?? num(u.seconds);
  if (sec != null && sec > 0) return { kind: 'duration', minutes: Math.max(1, Math.ceil(sec / 60)) };
  const total = num(u.total_tokens);
  const io = (num(u.input_tokens) ?? 0) + (num(u.output_tokens) ?? 0);
  const tokens = total ?? (io > 0 ? io : null);
  if (tokens != null && tokens > 0) return { kind: 'tokens', tokens };
  return null;
}
export * from './cleanup.js';
