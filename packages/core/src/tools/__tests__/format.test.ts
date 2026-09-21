/**
 * 读工具的精简 / 详细两档：只有明写 detailed 才是详细档。
 */

import { describe, it, expect } from 'vitest';

import { formatArg } from '../format.js';

describe('formatArg', () => {
  it('明写 detailed 才是详细档，大小写与首尾空格不计', () => {
    expect(formatArg({ format: 'detailed' })).toBe('detailed');
    expect(formatArg({ format: '  Detailed ' })).toBe('detailed');
  });

  it('不传、写别的、写成非字符串一律按精简，不猜模型的意思', () => {
    expect(formatArg({})).toBe('concise');
    expect(formatArg({ format: 'concise' })).toBe('concise');
    expect(formatArg({ format: 'full' })).toBe('concise');
    expect(formatArg({ format: true })).toBe('concise');
  });
});
