/**
 * 向量原语单测（移植自 src-tauri/src/vector.rs 的 #[cfg(test)]）。
 */
import { describe, it, expect } from 'vitest';
import { blobToF32, checkDim, cosineSimilarity, f32ToBlob } from '../index.js';

const F32_MIN = -3.4028234663852886e38;
const F32_MAX = 3.4028234663852886e38;

describe('f32 BLOB 编解码', () => {
  it('往返保值', () => {
    const v = [0, 1.5, -2.25, 3.125, F32_MIN, F32_MAX];
    const blob = f32ToBlob(v);
    expect(blob.length).toBe(v.length * 4);
    expect(Array.from(blobToF32(blob, v.length))).toEqual(v);
  });

  it('是小端序（1.0f32 → 00 00 80 3F）', () => {
    expect(Array.from(f32ToBlob([1.0]))).toEqual([0x00, 0x00, 0x80, 0x3f]);
  });

  it('长度非 4 倍数时报错', () => {
    expect(() => blobToF32(new Uint8Array([0, 1, 2]), 1)).toThrow(/4 的整数倍/);
  });

  it('维度不符时报错', () => {
    expect(() => blobToF32(f32ToBlob([1, 2]), 1024)).toThrow(/维度不符/);
  });
});

describe('checkDim', () => {
  it('一致放行、不一致报错', () => {
    expect(() => checkDim(1024, 1024)).not.toThrow();
    expect(() => checkDim(3, 3)).not.toThrow();
    expect(() => checkDim(2, 1024)).toThrow();
    expect(() => checkDim(0, 1)).toThrow();
  });
});

describe('cosineSimilarity', () => {
  it('同向为 1', () => {
    expect(Math.abs(cosineSimilarity([1, 2, 3], [1, 2, 3]) - 1)).toBeLessThan(1e-6);
  });

  it('正交为 0', () => {
    expect(Math.abs(cosineSimilarity([1, 0], [0, 1]))).toBeLessThan(1e-6);
  });

  it('反向为 -1', () => {
    expect(Math.abs(cosineSimilarity([1, 2], [-1, -2]) + 1)).toBeLessThan(1e-6);
  });

  it('零向量返回 0（而非 NaN）', () => {
    expect(cosineSimilarity([0, 0, 0], [1, 2, 3])).toBe(0);
    expect(cosineSimilarity([1, 2, 3], [0, 0, 0])).toBe(0);
  });

  it('长度不等返回 0', () => {
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
  });
});
