import { describe, expect, it } from 'vitest';
import {
  DIARIZATION_MAX_MS,
  TRANSCRIBE_MODEL,
  buildAsrParameters,
  cacheUsable,
  estimateCostCny,
  fingerprintSource,
  parseAfinfoDuration,
  parseTranscriptionResult,
  summarizeUsage,
} from '../transcribe/index.js';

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
