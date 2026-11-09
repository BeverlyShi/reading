import { describe, expect, it } from 'vitest';
import { countMatches, fitScale, MAX_SCALE, MIN_SCALE, steppedScale } from '../pdfZoom';

const page = { width: 600, height: 800 };

describe('fitScale', () => {
  it('适应宽度按窗口宽算，封顶 1.5 倍', () => {
    expect(fitScale('width', { width: 300, height: 400 }, page)).toBe(0.5);
    expect(fitScale('width', { width: 3000, height: 400 }, page)).toBe(1.5);
  });
  it('适应整页取宽高里更紧的那个', () => {
    expect(fitScale('page', { width: 1200, height: 400 }, page)).toBe(0.5);
    expect(fitScale('page', { width: 300, height: 4000 }, page)).toBe(0.5);
  });
  it('手动倍数原样用', () => {
    expect(fitScale(2, { width: 300, height: 400 }, page)).toBe(2);
  });
  it('还没量出尺寸时不算出 0', () => {
    expect(fitScale('width', { width: 0, height: 0 }, page)).toBe(1);
  });
});

describe('steppedScale', () => {
  it('放大缩小都不超过范围', () => {
    expect(steppedScale(MAX_SCALE, 1)).toBe(MAX_SCALE);
    expect(steppedScale(MIN_SCALE, -1)).toBe(MIN_SCALE);
    expect(steppedScale(1, 1)).toBe(1.25);
  });
});

describe('countMatches', () => {
  it('不分大小写，空查询不算', () => {
    expect(countMatches('Price, price and PRICE', 'price')).toBe(3);
    expect(countMatches('abc', '  ')).toBe(0);
    expect(countMatches('定价和定价', '定价')).toBe(2);
  });
});
