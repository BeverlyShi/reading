import { describe, expect, it } from 'vitest';
import type { EvidenceAssessment, TranscriptEntry } from '../protocol';
import {
  applyResearchProgressUpdate,
  applyProgressProposal,
  deriveResearchProgress,
  progressFromEntrance,
} from '../research/researchProgress';

const entrance: EvidenceAssessment = {
  answerDimensions: [
    { id: 'd1', label: '定义', necessity: 'required', status: 'missing', supportingAliases: [] },
    { id: 'd2', label: '机制', necessity: 'required', status: 'missing', supportingAliases: [] },
  ],
  verdict: 'insufficient',
};

function assistant(
  turnIndex: number,
  toolUseId: string,
  tool: string,
  input: Record<string, unknown>,
): TranscriptEntry {
  return { kind: 'assistant', turnIndex, ordinal: 0, toolCalls: [{ toolUseId, tool, input }] };
}

function result(turnIndex: number, toolUseId: string, errorCode?: string): TranscriptEntry {
  return {
    kind: 'tool_result', turnIndex, ordinal: 1, toolUseId, content: errorCode ? `error:${errorCode}` : 'ok',
    ...(errorCode ? { isError: true, errorCode } : {}),
  };
}

describe('canonical ResearchProgress', () => {
  it('禁止 supported→missing 与 alias 删除', () => {
    const prior = progressFromEntrance({
      answerDimensions: [
        { ...entrance.answerDimensions[0], status: 'supported', supportingAliases: ['src_1'] },
        entrance.answerDimensions[1],
      ],
      verdict: 'insufficient',
    });
    expect(applyProgressProposal(prior, entrance, new Set([1]), 2)).toMatchObject({
      ok: false, issue: { kind: 'status_regression', dimensionId: 'd1' },
    });

    const aliasRemoved: EvidenceAssessment = {
      answerDimensions: [
        { ...entrance.answerDimensions[0], status: 'supported', supportingAliases: [] },
        entrance.answerDimensions[1],
      ],
      verdict: 'insufficient',
    };
    expect(applyProgressProposal(prior, aliasRemoved, new Set([1]), 2)).toMatchObject({
      ok: false, issue: { kind: 'alias_removed', dimensionId: 'd1', alias: 'src_1' },
    });
  });

  it('拒绝删除/降级 required、结构变化和无关非法 alias，失败不改 prior', () => {
    const prior = progressFromEntrance(entrance);
    const deleted: EvidenceAssessment = { answerDimensions: [entrance.answerDimensions[0]], verdict: 'insufficient' };
    expect(applyProgressProposal(prior, deleted, new Set(), 1)).toMatchObject({
      ok: false, issue: { kind: 'structure_changed' },
    });
    const changedNecessity: EvidenceAssessment = {
      answerDimensions: [entrance.answerDimensions[0], { ...entrance.answerDimensions[1], necessity: 'optional' }],
      verdict: 'insufficient',
    };
    expect(applyProgressProposal(prior, changedNecessity, new Set(), 1)).toMatchObject({
      ok: false, issue: { kind: 'structure_changed' },
    });
    const invalidAlias: EvidenceAssessment = {
      answerDimensions: [entrance.answerDimensions[0], {
        ...entrance.answerDimensions[1], supportingAliases: ['src_99'],
      }],
      verdict: 'insufficient',
    };
    expect(applyProgressProposal(prior, invalidAlias, new Set([1]), 1)).toMatchObject({
      ok: false, issue: { kind: 'invalid_alias', dimensionId: 'd2', alias: 'src_99' },
    });
  });

  it('同轮多调用携带同一 proposal：状态跃迁幂等，attempt 按真实调用累计', () => {
    const proposal: EvidenceAssessment = {
      answerDimensions: [
        { ...entrance.answerDimensions[0], status: 'supported', supportingAliases: ['src_1'] },
        entrance.answerDimensions[1],
      ],
      verdict: 'insufficient',
    };
    const transcript: TranscriptEntry[] = [
      assistant(0, 'begin', 'begin_research', { assessment: entrance }),
      assistant(1, 's1', 'search_books', { gapId: 'd2', assessment: proposal }),
      result(1, 's1'),
      // 同一轮第二个调用在真实 transcript 中属于同一 assistant；拆成第二行仍验证 reducer
      // 对同 proposal 的状态应用幂等，而 attempt 事实各自计数。
      assistant(1, 's2', 'search_web', { gapId: 'd2', assessment: proposal }),
      result(1, 's2'),
    ];
    const progress = deriveResearchProgress(transcript, new Set([1]));
    expect(progress?.answerDimensions[0]).toMatchObject({
      status: 'supported', supportingAliases: ['src_1'], lastUpdatedTurn: 1,
    });
    expect(progress?.answerDimensions[1]).toMatchObject({ attempts: 2, status: 'missing' });
  });

  it('单个 source_exhausted 不把整个 gap 判 blocked；blocked 只接受会话级权威输入', () => {
    const transcript: TranscriptEntry[] = [
      assistant(0, 'begin', 'begin_research', { assessment: entrance }),
      assistant(1, 's1', 'search_books', { gapId: 'd1', assessment: entrance }),
      result(1, 's1', 'source_exhausted'),
    ];
    expect(deriveResearchProgress(transcript, new Set())?.answerDimensions[0].status).toBe('missing');
    expect(deriveResearchProgress(transcript, new Set(), new Set(['d1']))?.answerDimensions[0].status).toBe('blocked');
  });

  it('resume 与 uninterrupted 从同一持久化前缀归约到完全相同结果', () => {
    const proposal: EvidenceAssessment = {
      answerDimensions: [
        { ...entrance.answerDimensions[0], status: 'supported', supportingAliases: ['src_1'] },
        entrance.answerDimensions[1],
      ],
      verdict: 'insufficient',
    };
    const prefix: TranscriptEntry[] = [
      assistant(0, 'begin', 'begin_research', { assessment: entrance }),
      assistant(1, 's1', 'search_books', { gapId: 'd1', assessment: proposal }),
    ];
    expect(deriveResearchProgress(prefix, new Set([1]))).toEqual(progressFromEntrance(entrance));
    const completed = [...prefix, result(1, 's1')];
    const uninterrupted = deriveResearchProgress(completed, new Set([1]));
    const resumed = deriveResearchProgress([...prefix, result(1, 's1')], new Set([1]));
    expect(resumed).toEqual(uninterrupted);
  });

  it('update_research_progress 增量支持维度并保留已有 alias，重复归约幂等', () => {
    const prior = progressFromEntrance(entrance);
    const first = applyResearchProgressUpdate(prior, {
      patches: [{ dimensionId: 'd1', supportingAliases: ['src_1'] }],
    }, new Set([1, 2]), 1);
    expect(first.ok && first.progress.answerDimensions[0]).toMatchObject({
      id: 'd1', status: 'supported', supportingAliases: ['src_1'], lastUpdatedTurn: 1,
    });
    if (!first.ok) throw new Error('progress update 应成功');
    const replay = applyResearchProgressUpdate(first.progress, {
      patches: [{ dimensionId: 'd1', supportingAliases: ['src_1', 'src_2'] }],
    }, new Set([1, 2]), 1);
    expect(replay.ok && replay.progress.answerDimensions[0]).toMatchObject({
      supportingAliases: ['src_1', 'src_2'], status: 'supported',
    });
  });

  it('update_research_progress 拒绝未知维度与未登记 alias', () => {
    const prior = progressFromEntrance(entrance);
    expect(applyResearchProgressUpdate(prior, {
      patches: [{ dimensionId: 'unknown', supportingAliases: ['src_1'] }],
    }, new Set([1]), 1)).toMatchObject({ ok: false, issue: { kind: 'unknown_dimension' } });
    expect(applyResearchProgressUpdate(prior, {
      patches: [{ dimensionId: 'd1', supportingAliases: ['src_9'] }],
    }, new Set([1]), 1)).toMatchObject({ ok: false, issue: { kind: 'invalid_alias', alias: 'src_9' } });
  });

  it('reducer 归约新 update，仍兼容旧 search assessment transcript', () => {
    const updateTranscript: TranscriptEntry[] = [
      assistant(0, 'begin', 'begin_research', { assessment: entrance }),
      assistant(1, 'update', 'update_research_progress', {
        patches: [{ dimensionId: 'd1', supportingAliases: ['src_1'] }],
      }),
      result(1, 'update'),
    ];
    expect(deriveResearchProgress(updateTranscript, new Set([1]))?.answerDimensions[0]).toMatchObject({
      status: 'supported', supportingAliases: ['src_1'],
    });

    const legacyAssessment: EvidenceAssessment = {
      answerDimensions: [
        { ...entrance.answerDimensions[0], status: 'supported', supportingAliases: ['src_1'] },
        entrance.answerDimensions[1],
      ],
      verdict: 'insufficient',
    };
    const legacyTranscript: TranscriptEntry[] = [
      assistant(0, 'begin', 'begin_research', { assessment: entrance }),
      assistant(1, 'search', 'search_books', { gapId: 'd2', assessment: legacyAssessment }),
      result(1, 'search'),
    ];
    expect(deriveResearchProgress(legacyTranscript, new Set([1]))?.answerDimensions[0].status).toBe('supported');
  });
});
