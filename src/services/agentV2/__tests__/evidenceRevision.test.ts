/**
 * evidenceRevision.test.ts — Evidence Revision 派生规则（方案 §3.3 / §五-阶段2 第 1-3 项）
 *
 * 纯派生层，全部离线：输入是登记簿快照（SearchCandidateRecord[] + 别名→轮次映射），输出是
 * revision 链。这里钉的是「什么时候产生新 revision、什么时候复用上一个、id 怎么算」——Gate
 * 只对新 revision 跑一次，这三条错一条就会多问或少问判官。
 */
import { describe, expect, it } from 'vitest';
import type { SearchCandidateRecord } from '../protocol';
import {
  deriveEvidenceRevisions,
  type EvidenceRevision,
  latestEvidenceRevision,
  producerOf,
  taskContractHashOf,
} from '../research/evidenceRevision';
import { AGENT_V2_SCHEMA_VERSION, type TaskContract } from '../protocol';

const SESSION_ID = 'research:task-1';
const CONTRACT: TaskContract = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  resolvedQuestion: '作者为什么反对经验主义？',
  resolvedScope: { status: 'none' },
  sourceConstraint: { mode: 'none' },
  answerRequirements: [],
};
const CONTRACT_HASH = taskContractHashOf(CONTRACT);

function candidate(
  aliasOrdinal: number,
  overrides: Partial<SearchCandidateRecord> = {},
): SearchCandidateRecord {
  return {
    candidateRef: `cand_${aliasOrdinal}`,
    actionId: `action_${aliasOrdinal}`,
    researchSessionId: SESSION_ID,
    sourceType: 'book',
    citable: true,
    snippet: `摘录-${aliasOrdinal}`,
    sourceFacts: { bookRef: 'book:b1', bookTitle: '《活着》' },
    aliasOrdinal,
    ...overrides,
  };
}

function webCandidate(aliasOrdinal: number, origin: 'search' | 'read_page'): SearchCandidateRecord {
  return candidate(aliasOrdinal, {
    sourceType: 'web',
    origin,
    sourceFacts: { url: `https://example.com/p${aliasOrdinal}`, title: 'p' },
  });
}

/** 当前 revision（链尾）；lib 目标未开 es2022，不用 Array.prototype.at */
function last(revisions: EvidenceRevision[]): EvidenceRevision {
  return revisions[revisions.length - 1];
}

function derive(candidates: SearchCandidateRecord[], turnByAlias?: Map<number, number>) {
  return deriveEvidenceRevisions({
    researchSessionId: SESSION_ID,
    taskContractHash: CONTRACT_HASH,
    candidates,
    ...(turnByAlias ? { turnByAlias } : {}),
    now: '2026-01-01T00:00:00.000Z',
  });
}

describe('deriveEvidenceRevisions · 何时产生新 revision', () => {
  it('每一批新增可引用别名产生一个 revision，候选累积、newAliases 只含本批', () => {
    const revisions = derive(
      [candidate(1), candidate(2), candidate(3)],
      new Map([[1, 0], [2, 1], [3, 1]]),
    );
    expect(revisions).toHaveLength(2);
    expect(revisions[0].newAliases).toEqual(['src_1']);
    expect(revisions[0].candidates.map(c => c.alias)).toEqual(['src_1']);
    // 第二批两条同轮候选合成一个 revision（同一轮 = 同一次取证尝试，Gate 只跑一次）
    expect(revisions[1].newAliases).toEqual(['src_2', 'src_3']);
    expect(revisions[1].candidates.map(c => c.alias)).toEqual(['src_1', 'src_2', 'src_3']);
    expect(revisions[1].sourceTurnIds).toEqual(['turn:1']);
  });

  it('空结果 / 被拒 / 与登记簿完全重复的一轮不新增别名 → 复用上一 revision（id 不变）', () => {
    const before = derive([candidate(1), candidate(2)], new Map([[1, 0], [2, 1]]));
    // 第 2 轮只命中已登记候选（复用旧别名，不新增行），登记簿快照因此逐字不变
    const after = derive([candidate(1), candidate(2)], new Map([[1, 0], [2, 1]]));
    expect(last(after).id).toBe(last(before).id);
    expect(after).toHaveLength(2);
  });

  it('一条可引用候选都没有 → 没有 revision（不可引用候选不构成证据版本）', () => {
    expect(derive([])).toEqual([]);
    expect(derive([candidate(1, { citable: false })])).toEqual([]);
    expect(latestEvidenceRevision({
      researchSessionId: SESSION_ID, taskContractHash: CONTRACT_HASH, candidates: [],
    })).toBeUndefined();
  });

  it('按 alias 稳定排序去重：入参顺序不影响候选顺序与 id', () => {
    const turns = new Map([[1, 0], [2, 0], [3, 0]]);
    const ascending = derive([candidate(1), candidate(2), candidate(3)], turns);
    const shuffled = derive([candidate(3), candidate(1), candidate(2)], turns);
    expect(last(shuffled).candidates.map(c => c.alias)).toEqual(['src_1', 'src_2', 'src_3']);
    expect(last(shuffled).id).toBe(last(ascending).id);
  });
});

describe('deriveEvidenceRevisions · id 的确定性', () => {
  it('同一份登记簿快照跨进程重算得同一个 id（会话 + 契约 + 证据版本）', () => {
    const first = derive([candidate(1), candidate(2)], new Map([[1, 0], [2, 1]]));
    const second = derive([candidate(1), candidate(2)], new Map([[1, 0], [2, 1]]));
    expect(second.map(r => r.id)).toEqual(first.map(r => r.id));
    expect(last(first).id).toMatch(/^rev_[0-9a-f]+$/);
  });

  it('会话不同 / 契约不同 / 证据版本不同 → id 不同', () => {
    const base = last(derive([candidate(1)], new Map([[1, 0]])));
    const otherSession = last(deriveEvidenceRevisions({
      researchSessionId: 'research:task-2', taskContractHash: CONTRACT_HASH, candidates: [candidate(1)],
    }));
    const otherContract = last(deriveEvidenceRevisions({
      researchSessionId: SESSION_ID,
      taskContractHash: taskContractHashOf({ ...CONTRACT, resolvedQuestion: '换一个问题' }),
      candidates: [candidate(1)],
    }));
    const moreEvidence = last(derive([candidate(1), candidate(2)], new Map([[1, 0], [2, 0]])));
    expect(new Set([base.id, otherSession.id, otherContract.id, moreEvidence.id]).size).toBe(4);
  });

  it('契约哈希与键序无关（同一份契约不同键序恒等）', () => {
    const reordered = {
      answerRequirements: [],
      sourceConstraint: { mode: 'none' as const },
      resolvedScope: { status: 'none' as const },
      resolvedQuestion: CONTRACT.resolvedQuestion,
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
    };
    expect(taskContractHashOf(reordered)).toBe(CONTRACT_HASH);
  });

  it('轮次映射缺席（未接线的旧装配）时退化成单个 revision，但当前 id 与完整派生逐字相同', () => {
    const full = derive([candidate(1), candidate(2)], new Map([[1, 0], [2, 1]]));
    const degraded = derive([candidate(1), candidate(2)]);
    expect(degraded).toHaveLength(1);
    expect(degraded[0].id).toBe(last(full).id);
    expect(degraded[0].sourceTurnIds).toEqual([]);
  });
});

describe('deriveEvidenceRevisions · 候选事实来源', () => {
  it('producedBy 覆盖三个 producer，且按固定顺序（book=检索，web 按 origin 区分读页）', () => {
    expect(producerOf(candidate(1))).toBe('search_books');
    expect(producerOf(webCandidate(2, 'search'))).toBe('search_web');
    expect(producerOf(webCandidate(3, 'read_page'))).toBe('read_page');
    // 旧数据没有 origin 列 → 按 'search' 语义处理
    expect(producerOf(candidate(4, { sourceType: 'web', sourceFacts: { url: 'u' } }))).toBe('search_web');

    const revisions = derive(
      [candidate(1), webCandidate(2, 'read_page'), webCandidate(3, 'search')],
      new Map([[1, 0], [2, 1], [3, 1]]),
    );
    expect(revisions[0].producedBy).toEqual(['search_books']);
    expect(revisions[1].producedBy).toEqual(['search_web', 'read_page']);
  });

  it('candidate 逐字取登记簿记录：excerpt=snippet，sourceRef 按来源取 bookRef/url，producer 逐条标注', () => {
    const revision = last(derive(
      [candidate(1), webCandidate(2, 'search'), webCandidate(3, 'read_page')],
      new Map([[1, 0], [2, 0], [3, 0]]),
    ));
    expect(revision.candidates[0]).toEqual({
      alias: 'src_1',
      sourceType: 'book',
      excerpt: '摘录-1',
      sourceRef: 'book:b1',
      producer: 'search_books',
      contentKind: 'body',
    });
    expect(revision.candidates[1].sourceRef).toBe('https://example.com/p2');
    // WP-9：expand_page 校验要靠 producer 把「web 检索摘要」和「读页产物」分开
    expect(revision.candidates.map(c => c.producer)).toEqual(['search_books', 'search_web', 'read_page']);
  });

  it('web 候选带上 sourceFacts.publishedAt（特斯拉方案 3：Gate 要拿它跟需求日期硬比）', () => {
    const revision = last(derive([
      candidate(1, {
        sourceType: 'web',
        origin: 'search',
        sourceFacts: { url: 'https://example.com/p1', publishedAt: '2026-08-07T13:05:00Z' },
      }),
      // 日期缺席不猜：字段不设置，渲染层落回 [日期未知]
      candidate(2, { sourceType: 'web', origin: 'search', sourceFacts: { url: 'https://example.com/p2' } }),
      // 书没有发布日期语义，即便 sourceFacts 里混进了日期也不读
      candidate(3, { sourceFacts: { bookRef: 'book:b1', publishedAt: '2026-08-07' } }),
    ], new Map([[1, 0], [2, 0], [3, 0]])));
    expect(revision.candidates.map(c => c.publishedAt)).toEqual(['2026-08-07', undefined, undefined]);
  });

  it('coverage 骨架条目（sourceFacts.structuralSample）判 skeleton，其余判 body', () => {
    const revision = last(derive([
      candidate(1, { sourceFacts: { bookRef: 'book:b1', structuralSample: true } }),
      candidate(2),
    ], new Map([[1, 0], [2, 0]])));
    expect(revision.candidates.map(c => c.contentKind)).toEqual(['skeleton', 'body']);
  });
});

describe('coverageUnitRef（阶段 5 §3.7）', () => {
  it('登记簿事实里的 coverageUnitRef 原样读回，缺席时不猜（不从 chapterTitle 反推）', () => {
    const withUnit = candidate(1, {
      sourceFacts: {
        bookRef: 'book:b1',
        bookTitle: '《活着》',
        chapterTitle: '第一章 起',
        coverageUnitRef: 'chapter:b1:c1.xhtml',
      },
    });
    const withoutUnit = candidate(2, {
      sourceFacts: { bookRef: 'book:b1', bookTitle: '《活着》', chapterTitle: '第二章 承' },
    });
    const revision = last(derive([withUnit, withoutUnit]));
    expect(revision.candidates.map(item => item.coverageUnitRef))
      .toEqual(['chapter:b1:c1.xhtml', undefined]);
  });
});
