/**
 * ftsTokenize 一致性测试（移植自 src-tauri/tests/fts_tokenize_bin.rs + fts.rs 单测）。
 *
 * golden 数据原样搬自 Rust 版：@node-rs/jieba 与 jieba-rs 是同一内核 + 同一默认词典，
 * 分词结果必须逐字一致——否则老库里 chunk_fts 存的 token 与新实现分出的对不上，
 * BM25 通路会静默失灵。词典版本升级导致漂移时，这里第一时间炸出来。
 */
import { describe, it, expect } from 'vitest';
import { ftsTokenize, stripBookTitlePrefix } from '../index.js';

const INPUTS = [
  '人工智能的CUDA生态',
  'hello world',
  '人工智能 and CUDA 混排',
  '含标点，逗号、顿号；分号！',
  '20 ng/mL 的剂量',
  '《红楼梦》第五回',
];

const GOLDEN = [
  '人工 智能 人工智能 的 cuda 生态',
  'hello world',
  '人工 智能 人工智能 and cuda 混排',
  '含 标点 ， 逗号 、 顿号 ； 分 号 ！',
  '20 ng / ml 的 剂量',
  '《 红楼 红楼梦 》 第五 五回 第五回',
];

describe('ftsTokenize', () => {
  it('逐行匹配 Rust 版 golden（jieba 词典漂移会在此炸出）', () => {
    expect(INPUTS.map(ftsTokenize)).toEqual(GOLDEN);
  });

  it('中英混排正确切分', () => {
    const parts = ftsTokenize('人工智能的CUDA生态').split(' ');
    expect(parts).toContain('人工智能');
    expect(parts).toContain('cuda');
  });

  it('数字串保持整 token', () => {
    expect(ftsTokenize('300136 是股票代码').split(' ')).toContain('300136');
  });

  it('大写归一为小写', () => {
    const out = ftsTokenize('CUDA');
    expect(out).toContain('cuda');
    expect(out).not.toContain('CUDA');
  });

  it('空串/纯空白返回空串', () => {
    expect(ftsTokenize('')).toBe('');
    expect(ftsTokenize('   ')).toBe('');
  });
});

describe('stripBookTitlePrefix', () => {
  it('剥掉书名前缀、保留章题', () => {
    const out = stripBookTitlePrefix(
      '本段出自《深入理解计算机系统》「第五章：链接」，讨论了静态链接与动态链接的区别'
    );
    expect(out).toBe('「第五章：链接」，讨论了静态链接与动态链接的区别');
  });

  it('新模板（无书名）原样放过', () => {
    const text = '本段出自「第五章：链接」，讨论了静态链接与动态链接的区别';
    expect(stripBookTitlePrefix(text)).toBe(text);
  });

  it('英文注释原样放过', () => {
    const text = 'This passage is from "Chapter 5: Linking", it discusses static and dynamic linking';
    expect(stripBookTitlePrefix(text)).toBe(text);
  });
});
