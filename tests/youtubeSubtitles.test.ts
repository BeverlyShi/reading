// @vitest-environment node
/**
 * YouTube 字幕当文字稿（packages/desktop/src/youtube/subtitles.ts）：挑哪条字幕（原语言、人工优先、不要机翻）、
 * json3 / vtt 解析（自动字幕滚动去重、音效标注去掉）、合并成句子级的段、下载进度行。
 */
import { describe, expect, it } from 'vitest';
import {
  captionSegments,
  mergeCaptionFragments,
  parseJson3,
  parseVtt,
  pickSubtitleTrack,
  subLangsArg,
  ytDlpDownloadPercent,
} from '../packages/desktop/src/youtube/subtitles';

const fmt = [{ ext: 'json3', url: 'https://x' }];

describe('pickSubtitleTrack', () => {
  it('人工字幕优先，且要原语言那条', () => {
    expect(pickSubtitleTrack({
      language: 'en',
      subtitles: { 'zh-Hans': fmt, 'en-US': fmt },
      automatic_captions: { 'en-orig': fmt, en: fmt },
    })).toEqual({ lang: 'en-US', auto: false });
  });

  it('人工字幕只有译文：用原语言的自动字幕（-orig 那条），不用机翻', () => {
    expect(pickSubtitleTrack({
      language: 'en',
      subtitles: { es: fmt },
      automatic_captions: { 'zh-Hans': fmt, 'en-orig': fmt, en: fmt, fr: fmt },
    })).toEqual({ lang: 'en-orig', auto: true });
  });

  it('自动字幕没有 -orig：键名就是原语言的那条', () => {
    expect(pickSubtitleTrack({ language: 'zh-CN', automatic_captions: { en: fmt, zh: fmt } })).toEqual({ lang: 'zh', auto: true });
  });

  it('不知道原语言：人工按中文 → 英文 → 第一条；自动只认 -orig 或唯一一条', () => {
    expect(pickSubtitleTrack({ subtitles: { ja: fmt, en: fmt } })).toEqual({ lang: 'en', auto: false });
    expect(pickSubtitleTrack({ subtitles: { ja: fmt } })).toEqual({ lang: 'ja', auto: false });
    expect(pickSubtitleTrack({ automatic_captions: { 'de-orig': fmt, en: fmt } })).toEqual({ lang: 'de-orig', auto: true });
    expect(pickSubtitleTrack({ automatic_captions: { ko: fmt } })).toEqual({ lang: 'ko', auto: true });
    expect(pickSubtitleTrack({ automatic_captions: { ko: fmt, en: fmt } })).toBeNull();
  });

  it('没有字幕 / 只有聊天回放 / 空清单：null', () => {
    expect(pickSubtitleTrack({ language: 'en' })).toBeNull();
    expect(pickSubtitleTrack({ language: 'en', subtitles: { live_chat: fmt }, automatic_captions: { en: [] } })).toBeNull();
    expect(pickSubtitleTrack({ language: 'en', automatic_captions: { 'zh-Hans': fmt, fr: fmt } })).toBeNull();
  });

  it('--sub-langs 收正则：按字面精确匹配', () => {
    expect(subLangsArg('en-orig')).toBe('^en-orig$');
    expect(subLangsArg('zh.Hans')).toBe('^zh\\.Hans$');
  });
});

describe('解析与合并', () => {
  it('json3：拼 segs、去掉音效标注与空行事件', () => {
    const raw = JSON.stringify({
      events: [
        { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: '[Music]' }] },
        { tStartMs: 1000, dDurationMs: 3000, segs: [{ utf8: 'hello' }, { utf8: ' world', tOffsetMs: 500 }] },
        { tStartMs: 2500, aAppend: 1, segs: [{ utf8: '\n' }] },
        { tStartMs: 3000, dDurationMs: 2000, segs: [{ utf8: 'it&#39;s me.' }] },
      ],
    });
    expect(parseJson3(raw)).toEqual([
      { startMs: 1000, endMs: 4000, text: 'hello world' },
      { startMs: 3000, endMs: 5000, text: "it's me." },
    ]);
    expect(parseJson3('not json')).toEqual([]);
  });

  it('vtt 自动字幕：每屏重复上一行，只留新出的那行；行内时间戳与样式去掉', () => {
    const raw = [
      'WEBVTT',
      'Kind: captions',
      '',
      '00:00:00.000 --> 00:00:02.000 align:start position:0%',
      'so<00:00:00.500><c> today</c><00:00:01.000><c> we</c>',
      '',
      '00:00:02.000 --> 00:00:02.010 align:start position:0%',
      'so today we',
      '',
      '00:00:02.010 --> 00:00:04.000 align:start position:0%',
      'so today we',
      'talk<00:00:02.500><c> about</c><00:00:03.000><c> agents</c>',
      '',
      '00:00:04.000 --> 00:00:06.000',
      'talk about agents',
      'and tools &amp; more',
    ].join('\n');
    expect(parseVtt(raw)).toEqual([
      { startMs: 0, endMs: 2000, text: 'so today we' },
      { startMs: 2010, endMs: 4000, text: 'talk about agents' },
      { startMs: 4000, endMs: 6000, text: 'and tools & more' },
    ]);
  });

  it('合并：句末标点断句；没有标点时按停顿与长度断；中文不补空格', () => {
    expect(mergeCaptionFragments([
      { startMs: 0, endMs: 1000, text: 'so today we' },
      { startMs: 1000, endMs: 2500, text: 'talk about agents.' },
      { startMs: 2500, endMs: 3000, text: 'next' },
      { startMs: 6000, endMs: 7000, text: 'after a pause' },
    ])).toEqual([
      { idx: 0, beginMs: 0, endMs: 2500, text: 'so today we talk about agents.' },
      { idx: 1, beginMs: 2500, endMs: 3000, text: 'next' },
      { idx: 2, beginMs: 6000, endMs: 7000, text: 'after a pause' },
    ]);
    expect(mergeCaptionFragments([
      { startMs: 0, endMs: 1000, text: '大家好' },
      { startMs: 1000, endMs: 2000, text: '欢迎收听。' },
    ])).toEqual([{ idx: 0, beginMs: 0, endMs: 2000, text: '大家好欢迎收听。' }]);
    const long = Array.from({ length: 30 }, (_, i) => ({ startMs: i * 1000, endMs: i * 1000 + 1000, text: 'word word word word word' }));
    const merged = mergeCaptionFragments(long);
    expect(merged.length).toBeGreaterThan(1);
    expect(merged.every(s => s.text.length <= 200 && s.endMs - s.beginMs <= 21_000)).toBe(true);
  });

  it('事件时长盖住下一句：结束时间截到下一句开头，时间单调', () => {
    const out = mergeCaptionFragments([
      { startMs: 0, endMs: 5000, text: 'first line.' },
      { startMs: 2000, endMs: 6000, text: 'second line.' },
    ]);
    expect(out).toEqual([
      { idx: 0, beginMs: 0, endMs: 2000, text: 'first line.' },
      { idx: 1, beginMs: 2000, endMs: 6000, text: 'second line.' },
    ]);
  });

  it('captionSegments 按扩展名选解析器', () => {
    const json3 = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'hi.' }] }] });
    expect(captionSegments(json3, 'json3')).toEqual([{ idx: 0, beginMs: 0, endMs: 1000, text: 'hi.' }]);
    expect(captionSegments('WEBVTT\n\n00:01.000 --> 00:02.000\nhey.', 'vtt')).toEqual([{ idx: 0, beginMs: 1000, endMs: 2000, text: 'hey.' }]);
  });
});

describe('ytDlpDownloadPercent', () => {
  it('读进度行的百分比，别的行返回 null', () => {
    expect(ytDlpDownloadPercent('[download]  42.1% of   12.34MiB at  1.20MiB/s ETA 00:08')).toBe(42.1);
    expect(ytDlpDownloadPercent('[download] Destination: /x/audio.m4a')).toBeNull();
  });
});
