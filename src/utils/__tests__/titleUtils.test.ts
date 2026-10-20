// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { clampTitle, MAX_TITLE_LEN } from '../titleUtils';

describe('titleUtils.clampTitle', () => {
  it('should return normal short title unchanged', () => {
    const input = 'A normal book title';
    expect(clampTitle(input)).toBe(input);
  });

  it('should extract first line from multiline string', () => {
    const input = 'First line title\nSecond line ignored\nThird line ignored';
    expect(clampTitle(input)).toBe('First line title');
  });

  it('should trim whitespace around first line', () => {
    const input = '  Trimmed title  \n  ignored line';
    expect(clampTitle(input)).toBe('Trimmed title');
  });

  it('should truncate title longer than MAX_TITLE_LEN with ellipsis', () => {
    const longTitle = 'A'.repeat(MAX_TITLE_LEN + 50);
    const result = clampTitle(longTitle);
    expect(result.length).toBeLessThanOrEqual(MAX_TITLE_LEN + 1); // +1 for '…'
    expect(result).toMatch(/…$/);
    expect(result.slice(0, -1)).toBe('A'.repeat(MAX_TITLE_LEN));
  });

  it('should return default "未知书名" for empty string', () => {
    expect(clampTitle('')).toBe('未知书名');
  });

  it('should return default "未知书名" for whitespace-only string', () => {
    expect(clampTitle('   \n  \t  ')).toBe('未知书名');
  });

  it('should return default "未知书名" for null', () => {
    expect(clampTitle(null)).toBe('未知书名');
  });

  it('should return default "未知书名" for undefined', () => {
    expect(clampTitle(undefined)).toBe('未知书名');
  });

  it('should handle multiline with long first line', () => {
    const longFirstLine = 'A'.repeat(MAX_TITLE_LEN + 20);
    const input = `${longFirstLine}\nSecond line`;
    const result = clampTitle(input);
    expect(result).toMatch(/…$/);
    expect(result.length).toBeLessThanOrEqual(MAX_TITLE_LEN + 1);
  });

  it('should trim first line then check length', () => {
    const input = '  ' + 'B'.repeat(100) + '  \nignored';
    const result = clampTitle(input);
    // After trim: 100 B's (< 120), no ellipsis
    expect(result).toBe('B'.repeat(100));
  });

  it('should handle newline at exact boundary', () => {
    const nearLimit = 'X'.repeat(MAX_TITLE_LEN);
    const input = `${nearLimit}\nnext line`;
    expect(clampTitle(input)).toBe(nearLimit);
  });

  it('should handle newline just over boundary', () => {
    const overLimit = 'Y'.repeat(MAX_TITLE_LEN + 1);
    const input = `${overLimit}\nnext line`;
    const result = clampTitle(input);
    expect(result).toMatch(/…$/);
    expect(result.length).toBeLessThanOrEqual(MAX_TITLE_LEN + 1);
  });
});
