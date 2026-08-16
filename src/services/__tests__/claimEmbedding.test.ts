/**
 * claimEmbedding.test.ts — 观点级向量召回的纯函数与静默降级（大纲 2.0 · 阶段 3a）
 *
 * 只测不需要真 embedding 服务的部分：向量文本口径、候选提示措辞、非 Tauri 环境下的静默缺席。
 * 真调 API 的对拍不进 CI（测试必须自足，不依赖 key 与网络）。
 */

import { describe, it, expect } from 'vitest';

import {
  claimCandidateHint, claimEmbedText, recallSimilarClaims, syncClaimEmbeddings,
} from '../canvas/claimEmbedding';

describe('观点的向量文本', () => {
  it('AC-就是观点陈述本身，不拼父标题、不拼材料', () => {
    expect(claimEmbedText('  分税制让财权上收、事权下沉  ')).toBe('分税制让财权上收、事权下沉');
    expect(claimEmbedText('   ')).toBe('');
  });
});

describe('候选提示', () => {
  it('AC-列出观点 id、陈述与相似度，并说明它只是核对线索', () => {
    const hint = claimCandidateHint([
      { id: 'c-tax', text: '分税制让财权上收、事权下沉', score: 0.8123 },
      { id: 'c-land', text: '土地出让金是地方预算外主要收入', score: 0.4211 },
    ]);
    expect(hint).toContain('[c-tax] 分税制让财权上收、事权下沉（相似度 0.81）');
    expect(hint).toContain('[c-land]');
    expect(hint).toContain('不是判定结论');
  });

  it('AC-空命中返回空串（静默缺席，不说「没找到相似观点」）', () => {
    expect(claimCandidateHint([])).toBe('');
  });
});

describe('不可用时静默降级', () => {
  it('AC-非 Tauri 环境：写入直接返回，召回返回 null（不是空数组）', async () => {
    await expect(syncClaimEmbeddings([{ id: 'c1', text: '一句判断' }])).resolves.toBeUndefined();
    await expect(recallSimilarClaims('一句判断', [{ id: 'c1', text: '另一句判断' }]))
      .resolves.toBeNull();
  });

  it('AC-陈述为空即不召回：空字符串查不出任何东西，只会白花一次 embedding', async () => {
    await expect(recallSimilarClaims('   ', [{ id: 'c1', text: '一句判断' }])).resolves.toBeNull();
  });
});
