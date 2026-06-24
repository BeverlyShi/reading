/**
 * canvasDedupService.test.ts — 去重共享原语（BEV-262 收敛后）
 *
 * 全局节点去重引擎已删除（去重收口到簇级 canvasClusterDedupService）。
 * 本文件只覆盖保留的纯原语 normalizeLabel；judgeDuplicate 为网络判定，端到端验证。
 */

import { describe, it, expect } from 'vitest';
import { normalizeLabel } from '../canvasDedupService';

describe('normalizeLabel', () => {
  it('去首尾空格与标点', () => {
    expect(normalizeLabel('  多巴胺。 ')).toBe('多巴胺');
    expect(normalizeLabel('“多巴胺”，')).toBe('多巴胺');
  });
  it('英文大小写归一', () => {
    expect(normalizeLabel('Dopamine')).toBe(normalizeLabel('dopamine'));
  });
  it('全角转半角', () => {
    expect(normalizeLabel('ＤＡ')).toBe('da');
  });
  it('不剥括号注释：「多巴胺（神经递质）」≠「多巴胺」', () => {
    expect(normalizeLabel('多巴胺（神经递质）')).not.toBe(normalizeLabel('多巴胺'));
  });
});
