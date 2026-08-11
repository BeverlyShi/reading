/**
 * queryFingerprint.test.ts — 检索 query 归一与相似度尺子
 *
 * 纯函数测试。重点在**阈值两侧的分界**：措辞微调/词序调换/大小写空白差异必须判「实质相同」，
 * 换检索角度与加限定词（特斯拉那次救命改写 "historical data"）必须判「实质不同」——中英文各
 * 一组，中文没有空格、走单字切分，需要单独钉住。
 */
import { describe, it, expect } from 'vitest';
import {
  attemptFingerprint,
  fingerprintQuery,
  gapFingerprint,
  isQuerySubstantiallyDifferent,
  isQuerySubstantiallySame,
  querySimilarity,
} from '../research/queryFingerprint';

describe('fingerprintQuery / attemptFingerprint / gapFingerprint（既有口径不变）', () => {
  it('折叠空白 + 转小写', () => {
    expect(fingerprintQuery('  Tesla   Closing  Price ')).toBe('tesla closing price');
  });

  it('attemptFingerprint 对 targetIds 顺序无关', () => {
    expect(attemptFingerprint('search_books', 'Q', ['b2', 'b1']))
      .toBe(attemptFingerprint('search_books', 'q', ['b1', 'b2']));
  });

  it('gapFingerprint 对 targetRefs 顺序无关，且区分工具', () => {
    expect(gapFingerprint('d1', 'search_books', ['book:b2', 'book:b1']))
      .toBe(gapFingerprint(' d1 ', 'search_books', ['book:b1', 'book:b2']));
    expect(gapFingerprint('d1', 'search_web', []))
      .not.toBe(gapFingerprint('d1', 'search_books', []));
  });
});

describe('querySimilarity · 实质相同（英文）', () => {
  it.each([
    ['大小写与空白差异', 'Tesla   Closing Price ', 'tesla closing price'],
    ['词序调换', 'August 8 2025 Tesla closing price', 'Tesla closing price August 8 2025'],
    ['措辞微调（多一个介词与逗号）', 'Tesla closing price on August 8 2025', 'Tesla closing price August 8, 2025'],
    ['措辞微调（换语序 + 加 of）', 'Tesla closing price on August 8 2025', 'closing price of Tesla on August 8 2025'],
  ])('%s', (_label, a, b) => {
    expect(isQuerySubstantiallySame(a, b)).toBe(true);
  });
});

describe('querySimilarity · 实质不同（英文）', () => {
  it.each([
    ['加限定词 historical data（特斯拉那次救命改写）',
      'Tesla stock closing price August 8 2025',
      'Tesla stock closing price August 8 2025 historical data'],
    ['换检索角度（收盘价 → 财报指引）',
      'Tesla stock closing price August 8 2025',
      'Tesla Q2 2025 earnings call delivery guidance'],
    ['换主题词（TSLA 日线表）',
      'Tesla closing price August 8 2025',
      'TSLA daily OHLC time series August 2025'],
  ])('%s', (_label, a, b) => {
    expect(isQuerySubstantiallySame(a, b)).toBe(false);
  });
});

describe('querySimilarity · 实质相同（中文，无空格按单字切）', () => {
  it.each([
    ['空白差异（分词位置不同）', '特斯拉收盘价', '特斯拉 收盘价'],
    ['词序调换', '收盘价 特斯拉', '特斯拉 收盘价'],
    ['措辞微调（多一个「的」）', '特斯拉 8 月 8 日收盘价', '特斯拉8月8日的收盘价'],
  ])('%s', (_label, a, b) => {
    expect(isQuerySubstantiallySame(a, b)).toBe(true);
  });
});

describe('querySimilarity · 实质不同（中文）', () => {
  it.each([
    ['换检索角度', '特斯拉收盘价', '特斯拉股价历史数据走势'],
    ['加限定词', '忙碌大脑自测题目', '忙碌大脑自测题目完整二十题清单'],
    ['同书不同缺口', '忙碌大脑的定义', '忙碌大脑的典型症状表现'],
  ])('%s', (_label, a, b) => {
    expect(isQuerySubstantiallySame(a, b)).toBe(false);
  });
});

describe('querySimilarity · 边界', () => {
  it('自比为 1，空 query 一律 0（无从比较就不判相同）', () => {
    expect(querySimilarity('Tesla closing price', 'Tesla closing price')).toBe(1);
    expect(querySimilarity('', 'Tesla closing price')).toBe(0);
    expect(querySimilarity('   ', '   ')).toBe(0);
    expect(isQuerySubstantiallySame('', '')).toBe(false);
  });

  it('标点与符号只当分隔符，不影响判定', () => {
    expect(isQuerySubstantiallySame('Tesla: closing-price (Aug 8)', 'tesla closing price aug 8')).toBe(true);
  });
});

describe('isQuerySubstantiallyDifferent（换措辞侧入口）', () => {
  it('与任一已试 query 实质相同即判为「没换措辞」', () => {
    const priors = [
      'Tesla stock closing price August 8 2025',
      'TSLA share price close 2025-08-08',
    ];
    expect(isQuerySubstantiallyDifferent('tesla stock closing price on august 8, 2025', priors)).toBe(false);
  });

  it('与全部已试 query 都实质不同才判为「换了措辞」', () => {
    const priors = [
      'Tesla stock closing price August 8 2025',
      'TSLA share price close 2025-08-08',
    ];
    expect(isQuerySubstantiallyDifferent('TSLA daily OHLC historical data August 2025', priors)).toBe(true);
  });

  it('priors 为空 → 没有可比对象，按「不同」返回（是否保守拒绝由调用方决定）', () => {
    expect(isQuerySubstantiallyDifferent('anything', [])).toBe(true);
  });

  it('与防打转侧是同一把尺子：Different 恒等于「没有一条 Same」', () => {
    const priors = ['忙碌大脑自测题目', 'Busy Brain Test questions'];
    for (const candidate of ['忙碌大脑 自测题目', '忙碌大脑自测题目完整二十题清单', 'Busy Brain Test 20 questions']) {
      expect(isQuerySubstantiallyDifferent(candidate, priors))
        .toBe(!priors.some(prior => isQuerySubstantiallySame(candidate, prior)));
    }
  });
});
