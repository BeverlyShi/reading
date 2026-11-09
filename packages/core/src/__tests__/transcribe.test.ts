import { describe, expect, it } from 'vitest';
import {
  DIARIZATION_MAX_MS,
  TRANSCRIBE_MODEL,
  buildAsrParameters,
  cacheUsable,
  detectMp3Truncation,
  estimateCostCny,
  fingerprintSource,
  id3v2TagSize,
  parseAfinfoDuration,
  parseTranscriptionResult,
  summarizeUsage,
} from '../transcribe/index.js';

/** 造一个带 Info 标签的 MP3 第一帧；默认 MPEG1 立体声 192kbps 48kHz，帧数和字节数取自真实的 46:13 文件 */
function mp3Head(opts: { frames?: number; bytes?: number; flags?: number; tag?: string; header?: number[]; tagAt?: number; prefix?: number } = {}): Uint8Array {
  const { frames = 115554, bytes = 66559680, flags = 3, tag = 'Info', header = [0xff, 0xfb, 0xb4, 0x64], tagAt = 36, prefix = 0 } = opts;
  const out = new Uint8Array(prefix + 576);
  out.set(header, prefix);
  out.set(Array.from(tag, c => c.charCodeAt(0)), prefix + tagAt);
  const view = new DataView(out.buffer);
  view.setUint32(prefix + tagAt + 4, flags);
  view.setUint32(prefix + tagAt + 8, frames);
  view.setUint32(prefix + tagAt + 12, bytes);
  return out;
}

describe('detectMp3Truncation', () => {
  it('实际字节远少于声明：报出声明时长和实际时长', () => {
    expect(detectMp3Truncation(mp3Head(), 10_952_876)).toEqual({ declaredMs: 2_773_296, actualMs: 456_366 });
  });

  it('完整文件（含文件尾标签带来的多余字节）不算不完整', () => {
    expect(detectMp3Truncation(mp3Head(), 66_559_680)).toBeNull();
    expect(detectMp3Truncation(mp3Head(), 66_559_808)).toBeNull();
  });

  it('差距在误差内不提示', () => {
    expect(detectMp3Truncation(mp3Head(), 66_559_680 - 1000)).toBeNull();
  });

  it('短音频缺不到 3 秒不提示', () => {
    expect(detectMp3Truncation(mp3Head({ frames: 417, bytes: 240_192 }), 220_000)).toBeNull();
  });

  it('第一帧前有填充也能找到', () => {
    expect(detectMp3Truncation(mp3Head({ prefix: 32 }), 10_952_876 + 32)?.actualMs).toBe(456_366);
  });

  it('识别 Xing 标签和 MPEG2 单声道的标签位置', () => {
    expect(detectMp3Truncation(mp3Head({ tag: 'Xing' }), 10_952_876)).not.toBeNull();
    const mpeg2Mono = mp3Head({ header: [0xff, 0xf3, 0x80, 0xc4], tagAt: 13, frames: 10_000, bytes: 4_000_000 });
    // 22.05kHz × 576 样本：10000 帧 = 261.224 秒
    expect(detectMp3Truncation(mpeg2Mono, 1_000_000)).toEqual({ declaredMs: 261_224, actualMs: 65_306 });
  });

  it('没有 Info 标签、缺帧数或字节数、不是 MP3：无从判断', () => {
    expect(detectMp3Truncation(mp3Head({ tag: 'None' }), 1000)).toBeNull();
    expect(detectMp3Truncation(mp3Head({ flags: 1 }), 1000)).toBeNull();
    expect(detectMp3Truncation(new Uint8Array(4096), 1000)).toBeNull();
  });
});

describe('id3v2TagSize', () => {
  it('按同步安全整数算标签长度（含 10 字节头）', () => {
    const size = 892_746;
    const head = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]);
    expect(id3v2TagSize(head)).toBe(892_756);
  });

  it('带页脚多 10 字节；没有标签返回 0', () => {
    expect(id3v2TagSize(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0x10, 0, 0, 1, 0]))).toBe(148);
    expect(id3v2TagSize(new Uint8Array(10))).toBe(0);
  });
});

describe('buildAsrParameters', () => {
  it('只含官方字段 diarization_enabled 与 language_hints', () => {
    const { parameters, diarizationSkipped } = buildAsrParameters(60_000);
    expect(Object.keys(parameters).sort()).toEqual(['diarization_enabled', 'language_hints']);
    expect(parameters).toEqual({ diarization_enabled: true, language_hints: ['zh', 'en'] });
    expect(diarizationSkipped).toBe(false);
  });

  it('时长未知照开说话人分离，参数对象仍存在', () => {
    expect(buildAsrParameters(null).parameters.diarization_enabled).toBe(true);
    expect(buildAsrParameters(undefined).parameters).toBeTruthy();
  });

  it('超过两小时关掉说话人分离', () => {
    expect(buildAsrParameters(DIARIZATION_MAX_MS).parameters.diarization_enabled).toBe(true);
    const over = buildAsrParameters(DIARIZATION_MAX_MS + 1);
    expect(over.parameters.diarization_enabled).toBe(false);
    expect(over.diarizationSkipped).toBe(true);
  });
});

describe('缓存指纹与校验', () => {
  it('指纹含模型名，换模型后不同', () => {
    expect(fingerprintSource('/a.mp4|10|1')).toContain(TRANSCRIBE_MODEL);
    expect(fingerprintSource('/a.mp4|10|1', 'paraformer-v2')).not.toBe(fingerprintSource('/a.mp4|10|1'));
  });

  it('模型不一致或没有句子的缓存不可用', () => {
    const segments = [{ idx: 0, beginMs: 0, endMs: 1, text: 'x' }];
    expect(cacheUsable({ model: TRANSCRIBE_MODEL, segments })).toBe(true);
    expect(cacheUsable({ model: 'paraformer-v2', segments })).toBe(false);
    expect(cacheUsable({ segments })).toBe(false);
    expect(cacheUsable({ model: TRANSCRIBE_MODEL, segments: [] })).toBe(false);
    expect(cacheUsable(null)).toBe(false);
  });
});

describe('parseTranscriptionResult', () => {
  it('speaker_id 缺失记 null，空句跳过，words 忽略', () => {
    const segs = parseTranscriptionResult({
      transcripts: [{
        sentences: [
          { begin_time: 0, end_time: 900, text: ' 你好 ', sentence_id: 1, words: [{ text: '你好' }] },
          { begin_time: 900, end_time: 1000, text: '  ' },
          { begin_time: 1000, end_time: 2000, text: '再见', speaker_id: 1 },
        ],
      }],
    });
    expect(segs).toEqual([
      { idx: 0, beginMs: 0, endMs: 900, text: '你好', speakerId: null },
      { idx: 1, beginMs: 1000, endMs: 2000, text: '再见', speakerId: 1 },
    ]);
  });

  it('结构不对返回空', () => {
    expect(parseTranscriptionResult({})).toEqual([]);
    expect(parseTranscriptionResult(null)).toEqual([]);
  });
});

describe('杂项', () => {
  it('afinfo 时长解析', () => {
    expect(parseAfinfoDuration('File: a.wav\nestimated duration: 123.456 sec\n')).toBe(123456);
    expect(parseAfinfoDuration('nothing')).toBeNull();
  });

  it('预估费用：最低 0.1，按 0.1 元向上取整', () => {
    expect(estimateCostCny(60_000)).toBe(0.1);
    expect(estimateCostCny(3 * 3_600_000)).toBeCloseTo(0.3);
    expect(estimateCostCny(10.5 * 3_600_000)).toBeCloseTo(1.1);
  });

  it('usage 摘要：时长 → 分钟，token → 数量，都没有 → null', () => {
    expect(summarizeUsage({ duration: 61 })).toEqual({ kind: 'duration', minutes: 2 });
    expect(summarizeUsage({ total_tokens: 500 })).toEqual({ kind: 'tokens', tokens: 500 });
    expect(summarizeUsage({ input_tokens: 3, output_tokens: 4 })).toEqual({ kind: 'tokens', tokens: 7 });
    expect(summarizeUsage({})).toBeNull();
    expect(summarizeUsage(undefined)).toBeNull();
  });
});
