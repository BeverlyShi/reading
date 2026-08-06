/**
 * quoteVerification.test.ts — research/quoteVerification.ts（BEV-378 P0 引用验真）
 *
 * 纯函数单测，不碰 DB：候选用字面量构造，句级定位依赖用内存桩。
 * 覆盖四类失败码、验真语料的选取（book 用整段 text / web 用 snippet）、句级定位与降级。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  verifyCitationQuotes,
  verificationCorpusOf,
  type ResolvedCitation,
} from '../research/quoteVerification';
import type { ChunkSentence } from '../../citationLocator';
import type { SearchCandidateRecord } from '../protocol';

const CHUNK_TEXT =
  'A busy brain is a brain that cannot settle. The SHIFT method starts with sleep, '
  + 'because circadian rhythm sets the ceiling for everything else.';

function bookCandidate(overrides: Partial<SearchCandidateRecord> = {}): SearchCandidateRecord {
  return {
    candidateRef: 'cand_book_1',
    actionId: 'action-1',
    researchSessionId: 'research:task-1',
    sourceType: 'book',
    citable: true,
    // snippet 是被截断过的展示用文本；验真语料应取 sourceFacts.text 整段
    snippet: 'A busy brain is a brain that cannot settle.',
    sourceFacts: { bookRef: 'book:b1', bookTitle: 'The Busy Brain Cure', chunkId: 'chunk-1', text: CHUNK_TEXT },
    aliasOrdinal: 1,
    ...overrides,
  };
}

function webCandidate(overrides: Partial<SearchCandidateRecord> = {}): SearchCandidateRecord {
  return {
    candidateRef: 'cand_web_2',
    actionId: 'action-2',
    researchSessionId: 'research:task-1',
    sourceType: 'web',
    citable: true,
    snippet: 'Contextual retrieval improves recall by prepending chunk-specific context.',
    sourceFacts: { url: 'https://example.com/a', title: 'Example' },
    aliasOrdinal: 2,
    ...overrides,
  };
}

function resolved(...pairs: Array<[string, SearchCandidateRecord]>): ResolvedCitation[] {
  return pairs.map(([alias, candidate]) => ({ alias, candidate }));
}

describe('verificationCorpusOf · 验真语料的选取', () => {
  it('book 候选取 sourceFacts.text 整段原文，而不是被截断的 snippet', () => {
    expect(verificationCorpusOf(bookCandidate())).toBe(CHUNK_TEXT);
  });

  it('book 候选缺 text（历史数据）→ 回落 snippet', () => {
    const candidate = bookCandidate({ sourceFacts: { bookRef: 'book:b1', chunkId: 'chunk-1' } });
    expect(verificationCorpusOf(candidate)).toBe(candidate.snippet);
  });

  it('web 候选没有「整段原文」概念，恒取 snippet', () => {
    expect(verificationCorpusOf(webCandidate())).toBe(webCandidate().snippet);
  });

  it('P0-3B：候选带 contextNote 时验真语料仍只取 sourceFacts.text，不掺入注释', () => {
    const candidate = bookCandidate({ contextNote: 'AI 生成的导航说明，不应出现在验真语料里' });
    expect(verificationCorpusOf(candidate)).toBe(CHUNK_TEXT);
  });
});

describe('verifyCitationQuotes · 通过路径', () => {
  it('逐字引文命中整段原文 → ok，引文原样返回', async () => {
    const candidate = bookCandidate();
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', candidate]),
      [{ alias: 'src_1', quote: 'The SHIFT method starts with sleep' }],
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.issues).toEqual([]);
    expect(outcome.verified).toEqual([
      { alias: 'src_1', quote: 'The SHIFT method starts with sleep', locators: [] },
    ]);
  });

  it('引文落在 snippet 截断之外、但确实属于该 chunk → 仍然通过（用户跳过去找得到）', async () => {
    const candidate = bookCandidate();
    const quote = 'circadian rhythm sets the ceiling for everything else';
    expect(candidate.snippet).not.toContain(quote); // 前提：确实在 snippet 之外
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', candidate]),
      [{ alias: 'src_1', quote }],
    );
    expect(outcome.ok).toBe(true);
  });

  it('大小写与空白差异不影响验真（verifyQuote 归一化）', async () => {
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [{ alias: 'src_1', quote: 'the   shift METHOD starts\nwith sleep' }],
    );
    expect(outcome.ok).toBe(true);
  });

  it('同一别名给了多条引文 → 只取第一条（Evidence 幂等键是 candidate 粒度）', async () => {
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [
        { alias: 'src_1', quote: 'A busy brain is a brain that cannot settle' },
        { alias: 'src_1', quote: 'The SHIFT method starts with sleep' },
      ],
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.verified).toHaveLength(1);
    expect(outcome.verified[0].quote).toBe('A busy brain is a brain that cannot settle');
  });
});

describe('verifyCitationQuotes · 四类失败码', () => {
  it('引文短到对任何材料都成立 → quote_too_short，不当作验真通过', async () => {
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      // 'the' 归一化后是几乎任何英文材料的子串——没有长度下限就等于给了一条绕过通道
      [{ alias: 'src_1', quote: 'the' }],
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.issues[0]).toMatchObject({ alias: 'src_1', code: 'quote_too_short' });
    expect(outcome.verified).toEqual([]);
  });

  it('长度刚好在下限上的引文照常通过（阈值按去空白后计）', async () => {
    // 'The SHIFT method' 去空白后 14 < 16 → 不合格；补到 16 即通过
    const tooShort = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [{ alias: 'src_1', quote: 'The SHIFT method' }],
    );
    expect(tooShort.issues[0].code).toBe('quote_too_short');

    const justEnough = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [{ alias: 'src_1', quote: 'The SHIFT method starts' }],
    );
    expect(justEnough.ok).toBe(true);
  });

  it('整个 citationQuotes 缺省（旧数据/模型漏给）→ 每个别名各报一条 quote_missing', async () => {
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()], ['src_2', webCandidate()]),
      undefined,
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.issues.map(i => i.code)).toEqual(['quote_missing', 'quote_missing']);
    expect(outcome.verified).toEqual([]);
  });

  it('正文引用了但引文清单里没给 → quote_missing', async () => {
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()], ['src_2', webCandidate()]),
      [{ alias: 'src_1', quote: 'The SHIFT method starts with sleep' }],
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.issues).toHaveLength(1);
    expect(outcome.issues[0]).toMatchObject({ alias: 'src_2', code: 'quote_missing' });
  });

  it('引文只有空白 → 同样按 quote_missing 处理，不当作「给了」', async () => {
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [{ alias: 'src_1', quote: '   ' }],
    );
    expect(outcome.issues[0]).toMatchObject({ alias: 'src_1', code: 'quote_missing' });
  });

  it('给了引文但正文没引用该别名 → quote_orphan', async () => {
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [
        { alias: 'src_1', quote: 'The SHIFT method starts with sleep' },
        { alias: 'src_2', quote: '凭空捏造的依据' },
      ],
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.issues).toHaveLength(1);
    expect(outcome.issues[0]).toMatchObject({ alias: 'src_2', code: 'quote_orphan' });
  });

  it('引文是中文转述而非原文（跨语言改写）→ quote_unverified', async () => {
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [{ alias: 'src_1', quote: 'SHIFT 方法的第一步是睡眠，因为昼夜节律决定了其它一切的上限' }],
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.issues[0]).toMatchObject({ alias: 'src_1', code: 'quote_unverified' });
    expect(outcome.verified).toEqual([]);
  });

  it('BEV-378 核心场景：引文抄自邻接上下文（未登记为候选的文本）→ quote_unverified', async () => {
    // 邻接 chunk 的原文——模型在 tool_result 的 contextText 里见过，但它不属于被引用的候选
    const neighbourText = 'Chapter two introduces the four-week reset protocol.';
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [{ alias: 'src_1', quote: neighbourText }],
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.issues[0].code).toBe('quote_unverified');
  });

  it('P0-3B：引文抄自 context_note（AI 生成的导航注释）而非正文 → quote_unverified（BEV-368 §8.4 防误引）', async () => {
    // note 与正文刻意不重叠，模拟模型误从注释摘抄引文的场景
    const candidate = bookCandidate({ contextNote: 'This passage defines Busy Brain and its core symptoms.' });
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', candidate]),
      [{ alias: 'src_1', quote: candidate.contextNote! }],
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.issues[0]).toMatchObject({ alias: 'src_1', code: 'quote_unverified' });
    expect(outcome.verified).toEqual([]);
  });

  it('引文取自另一个别名的材料 → quote_unverified（不能张冠李戴）', async () => {
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()], ['src_2', webCandidate()]),
      [
        // src_1 挂了 web 候选的原文
        { alias: 'src_1', quote: 'Contextual retrieval improves recall' },
        { alias: 'src_2', quote: 'Contextual retrieval improves recall' },
      ],
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.issues).toHaveLength(1);
    expect(outcome.issues[0]).toMatchObject({ alias: 'src_1', code: 'quote_unverified' });
  });
});

describe('verifyCitationQuotes · 句级定位', () => {
  const sentences: ChunkSentence[] = [
    { text: 'A busy brain is a brain that cannot settle.', cfiRange: 'epubcfi(/6/4!/1)', seqInChunk: 0 },
    { text: 'The SHIFT method starts with sleep, ', cfiRange: 'epubcfi(/6/4!/2)', seqInChunk: 1 },
    { text: 'because circadian rhythm sets the ceiling for everything else.', cfiRange: 'epubcfi(/6/4!/3)', seqInChunk: 2 },
  ];

  it('命中单句 → locators 只含该句定位串', async () => {
    const chunkSentences = vi.fn(async () => sentences);
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [{ alias: 'src_1', quote: 'The SHIFT method starts with sleep' }],
      { chunkSentences },
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.verified[0].locators).toEqual(['epubcfi(/6/4!/2)']);
    expect(chunkSentences).toHaveBeenCalledWith('chunk-1');
  });

  it('引文跨两句 → locators 覆盖整个区间', async () => {
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [{ alias: 'src_1', quote: 'The SHIFT method starts with sleep, because circadian rhythm sets the ceiling' }],
      { chunkSentences: async () => sentences },
    );
    expect(outcome.verified[0].locators).toEqual(['epubcfi(/6/4!/2)', 'epubcfi(/6/4!/3)']);
  });

  it('取不到句子（非 Tauri / 无 sentences 行）→ 验真照常通过，只是没有句级定位', async () => {
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [{ alias: 'src_1', quote: 'The SHIFT method starts with sleep' }],
      { chunkSentences: async () => [] },
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.verified[0].locators).toEqual([]);
  });

  it('定位结果装不下引文（locateQuote 模糊兜底选错句）→ 丢弃句级定位，回落段级', async () => {
    // 模拟 fetchChunkSentences 因 cfi_range 缺失只捞回一部分句子：引文所在那句不在其中，
    // locateQuote 的模糊兜底会挑一句"公共子串最长"的句子交差。
    const partial: ChunkSentence[] = [
      { text: 'The SHIFT method is introduced later in the book.', cfiRange: 'epubcfi(/6/4!/9)', seqInChunk: 0 },
    ];
    const outcome = await verifyCitationQuotes(
      resolved(['src_1', bookCandidate()]),
      [{ alias: 'src_1', quote: 'The SHIFT method starts with sleep' }],
      { chunkSentences: async () => partial },
    );
    // 验真本身照常通过（引文确实在整段 chunk 原文里）
    expect(outcome.ok).toBe(true);
    // 但定位命中的那句并不包含这段引文 → 不给句级定位，让渲染层回落段级 CFI：
    // 落点是对的整段，好过自信地跳到错误的一句。
    expect(outcome.verified[0].locators).toEqual([]);
  });

  it('web 候选没有 chunkId → 不查句子，locators 为空', async () => {
    const chunkSentences = vi.fn(async () => sentences);
    const outcome = await verifyCitationQuotes(
      resolved(['src_2', webCandidate()]),
      [{ alias: 'src_2', quote: 'Contextual retrieval improves recall' }],
      { chunkSentences },
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.verified[0].locators).toEqual([]);
    expect(chunkSentences).not.toHaveBeenCalled();
  });
});
