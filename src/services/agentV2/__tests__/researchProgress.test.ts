import { describe, expect, it } from 'vitest';
import type { EvidenceAssessment, GateAssessmentRecord, TranscriptEntry } from '../protocol';
import {
  allRemainingGapsBlocked,
  applyGateAssessment,
  applyResearchProgressUpdate,
  applyProgressProposal,
  canonicalProgressSnapshotOf,
  deriveResearchProgress,
  gapAcquisitionTurnsOf,
  progressFromEntrance,
  MAX_GAP_ACQUISITION_TURNS,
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

  // 阶段 3：blocked 从 deriveResearchProgress 的入参挪到快照层（canonicalProgressSnapshotOf），
  // 事实来源换成结构化执行事实；「单次 source_exhausted 拒绝不判 blocked」的语义原样保留。
  it('单个 source_exhausted 拒绝不把 gap 判 blocked；blocked 只来自会话级执行事实', () => {
    const transcript: TranscriptEntry[] = [
      assistant(0, 'begin', 'begin_research', { assessment: entrance }),
      assistant(1, 's1', 'search_books', { gapId: 'd1', assessment: entrance }),
      result(1, 's1', 'source_exhausted'),
    ];
    const progress = deriveResearchProgress(transcript, new Set())!;
    expect(progress.answerDimensions[0].status).toBe('missing');
    expect(canonicalProgressSnapshotOf(progress).dimensions[0].status).toBe('missing');
    expect(canonicalProgressSnapshotOf(progress, { allSourcesExhausted: true }).dimensions[0])
      .toMatchObject({ status: 'blocked', blockedReason: { kind: 'source_exhausted', gapId: 'd1' } });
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

// ── 阶段 3：Gate assessment 是 canonical progress 的唯一写入者（方案 §3.5）──────

describe('canonical ProgressSnapshot · Gate 单调合并（阶段 3）', () => {
  function gate(
    dimensions: GateAssessmentRecord['dimensions'],
    options: { revisionId?: string; verdict?: GateAssessmentRecord['verdict'] } = {},
  ): GateAssessmentRecord {
    return {
      evidenceRevisionId: options.revisionId ?? 'rev_1',
      verdict: options.verdict ?? 'insufficient',
      dimensions,
    };
  }

  function gateTurn(turnIndex: number, assessment: GateAssessmentRecord): TranscriptEntry {
    return { kind: 'assistant', turnIndex, ordinal: 0, toolCalls: [], gateAssessment: assessment };
  }

  it('missing → supported 单向提升，已 supported 不因后续判定回退', () => {
    const prior = progressFromEntrance(entrance);
    const promoted = applyGateAssessment(prior, gate([
      { id: 'd1', status: 'supported', supportingAliases: ['src_1'] },
      { id: 'd2', status: 'missing', supportingAliases: [] },
    ]), new Set([1]), 1);
    expect(promoted.answerDimensions[0]).toMatchObject({
      status: 'supported', supportingAliases: ['src_1'], lastUpdatedTurn: 1,
    });

    // 第二次判定把 d1 改回 missing（模型波动）：canonical 不动摇
    const wobbled = applyGateAssessment(promoted, gate([
      { id: 'd1', status: 'missing', supportingAliases: [] },
      { id: 'd2', status: 'missing', supportingAliases: [] },
    ], { revisionId: 'rev_2' }), new Set([1]), 2);
    expect(wobbled.answerDimensions[0]).toMatchObject({ status: 'supported', supportingAliases: ['src_1'] });
  });

  it('supportingAliases 只做去重并集，后一次判定漏列旧 alias 也不会丢', () => {
    const prior = applyGateAssessment(progressFromEntrance(entrance), gate([
      { id: 'd1', status: 'supported', supportingAliases: ['src_1'] },
    ]), new Set([1, 2]), 1);
    const merged = applyGateAssessment(prior, gate([
      { id: 'd1', status: 'supported', supportingAliases: ['src_2', 'src_2'] },
    ], { revisionId: 'rev_2' }), new Set([1, 2]), 2);
    expect(merged.answerDimensions[0].supportingAliases).toEqual(['src_1', 'src_2']);
  });

  it('判定里缺席的维度保持原状；canonical 不认识的 id 一律忽略，结构只属于 Probe', () => {
    const prior = applyGateAssessment(progressFromEntrance(entrance), gate([
      { id: 'd2', status: 'supported', supportingAliases: ['src_1'] },
    ]), new Set([1]), 1);
    const next = applyGateAssessment(prior, gate([
      { id: 'unknown', status: 'supported', supportingAliases: ['src_1'] },
    ], { revisionId: 'rev_2' }), new Set([1]), 2);
    expect(next.answerDimensions.map(d => d.id)).toEqual(['d1', 'd2']);
    expect(next.answerDimensions[0]).toMatchObject({ status: 'missing', supportingAliases: [] });
    expect(next.answerDimensions[1]).toMatchObject({ status: 'supported', supportingAliases: ['src_1'] });
  });

  it('未登记 alias 支撑的 supported 不予采信（伪造 alias 已在 §3.4 被拒，这里是第二道）', () => {
    const merged = applyGateAssessment(progressFromEntrance(entrance), gate([
      { id: 'd1', status: 'supported', supportingAliases: ['src_9'] },
    ]), new Set([1]), 1);
    expect(merged.answerDimensions[0]).toMatchObject({ status: 'missing', supportingAliases: [] });
  });

  it('transcript 归约：Gate 判定按轮次合并，同一 revision 只归约一次', () => {
    const transcript: TranscriptEntry[] = [
      assistant(0, 'begin', 'begin_research', { assessment: entrance }),
      gateTurn(1, gate([
        { id: 'd1', status: 'supported', supportingAliases: ['src_1'] },
        { id: 'd2', status: 'missing', supportingAliases: [] },
      ])),
      // 无新 revision 时同一份判定会被幂等复用并写进下一轮：重复归约不改变结果
      gateTurn(2, gate([
        { id: 'd1', status: 'supported', supportingAliases: ['src_1'] },
        { id: 'd2', status: 'missing', supportingAliases: [] },
      ])),
      gateTurn(3, gate([
        { id: 'd1', status: 'missing', supportingAliases: [] },
        { id: 'd2', status: 'supported', supportingAliases: ['src_2'] },
      ], { revisionId: 'rev_2', verdict: 'sufficient' })),
    ];
    const progress = deriveResearchProgress(transcript, new Set([1, 2]))!;
    expect(progress.answerDimensions[0]).toMatchObject({
      status: 'supported', supportingAliases: ['src_1'], lastUpdatedTurn: 1,
    });
    expect(progress.answerDimensions[1]).toMatchObject({ status: 'supported', supportingAliases: ['src_2'] });
  });

  it('伪造/被拒的判定不会进 transcript，canonical 因此原地不动（无 gateAssessment 的轮次）', () => {
    const transcript: TranscriptEntry[] = [
      assistant(0, 'begin', 'begin_research', { assessment: entrance }),
      assistant(1, 's1', 'search_books', { gapId: 'd1' }),
      result(1, 's1'),
    ];
    const progress = deriveResearchProgress(transcript, new Set([1]))!;
    expect(progress.answerDimensions.map(d => d.status)).toEqual(['missing', 'missing']);
    expect(canonicalProgressSnapshotOf(progress).openRequiredGapIds).toEqual(['d1', 'd2']);
  });

  it('逐 gap 尝试按研究轮计数：同轮多条 query 只算一轮，达上限后 gap 判 blocked', () => {
    const entries: TranscriptEntry[] = [assistant(0, 'begin', 'begin_research', { assessment: entrance })];
    for (let turnIndex = 1; turnIndex <= MAX_GAP_ACQUISITION_TURNS; turnIndex += 1) {
      entries.push({
        kind: 'assistant',
        turnIndex,
        ordinal: 0,
        toolCalls: [
          { toolUseId: `a${turnIndex}`, tool: 'search_books', input: { gapId: 'd1', query: `q${turnIndex}a` } },
          { toolUseId: `b${turnIndex}`, tool: 'search_books', input: { gapId: 'd1', query: `q${turnIndex}b` } },
        ],
      });
      entries.push(
        result(turnIndex, `a${turnIndex}`),
        { ...(result(turnIndex, `b${turnIndex}`) as Extract<TranscriptEntry, { kind: 'tool_result' }>), ordinal: 2 },
      );
    }
    const turnsByGap = gapAcquisitionTurnsOf(entries);
    expect(turnsByGap.get('d1')).toBe(MAX_GAP_ACQUISITION_TURNS);

    const progress = deriveResearchProgress(entries, new Set())!;
    // attempts 仍按真实调用累计（每轮两条 query）
    expect(progress.answerDimensions[0].attempts).toBe(MAX_GAP_ACQUISITION_TURNS * 2);
    const snapshot = canonicalProgressSnapshotOf(progress, { acquisitionTurnsByGap: turnsByGap });
    expect(snapshot.dimensions[0]).toMatchObject({
      status: 'blocked', blockedReason: { kind: 'gap_attempt_limit', gapId: 'd1' },
    });
    expect(snapshot.openRequiredGapIds).toEqual(['d2']);
    // d2 仍开放 → 还没到 all_remaining_gaps_blocked
    expect(allRemainingGapsBlocked(snapshot)).toBeUndefined();
  });

  it('read_page 的 gap 归属只在 acquisition 元信息上，参数里没有 gapId 也能对上账', () => {
    const entries: TranscriptEntry[] = [
      assistant(0, 'begin', 'begin_research', { assessment: entrance }),
      {
        kind: 'assistant',
        turnIndex: 1,
        ordinal: 0,
        toolCalls: [{
          toolUseId: 'r1',
          tool: 'read_page',
          input: { alias: 'src_1' },
          acquisition: { origin: 'gate_policy', gapId: 'd2', actionKey: 'k1' },
        }],
      },
      result(1, 'r1'),
    ];
    expect(gapAcquisitionTurnsOf(entries).get('d2')).toBe(1);
  });

  it('全部 required 缺口被执行事实判死 → all_remaining_gaps_blocked 给出终止原因', () => {
    const progress = progressFromEntrance(entrance);
    const snapshot = canonicalProgressSnapshotOf(progress, { allSourcesExhausted: true });
    expect(snapshot.openRequiredGapIds).toEqual([]);
    expect(allRemainingGapsBlocked(snapshot)).toEqual({ kind: 'source_exhausted', gapId: 'd1' });

    // 已 supported 的缺口不是 blocked：全部 supported 时不产出终止原因
    const supported = applyGateAssessment(progress, {
      evidenceRevisionId: 'rev_1',
      verdict: 'sufficient',
      dimensions: [
        { id: 'd1', status: 'supported', supportingAliases: ['src_1'] },
        { id: 'd2', status: 'supported', supportingAliases: ['src_1'] },
      ],
    }, new Set([1]), 1);
    expect(allRemainingGapsBlocked(canonicalProgressSnapshotOf(supported))).toBeUndefined();
  });
});

/**
 * 主线 B：三态在 canonical progress 里的单调合并与快照归约。
 * 优先级 supported > confirmed_absent > missing。
 */
describe('canonical progress · confirmed_absent（主线 B）', () => {
  function gate(
    dimensions: GateAssessmentRecord['dimensions'],
  ): GateAssessmentRecord {
    return { evidenceRevisionId: 'rev_1', verdict: 'insufficient', dimensions };
  }

  it('missing → confirmed_absent 需带非空别名（缺席证明），空别名不改状态', () => {
    const prior = progressFromEntrance(entrance);
    const withAliases = applyGateAssessment(prior, gate([
      { id: 'd1', status: 'confirmed_absent', supportingAliases: ['src_1'] },
      { id: 'd2', status: 'missing', supportingAliases: [] },
    ]), new Set([1]), 1);
    expect(withAliases.answerDimensions[0]).toMatchObject({
      status: 'confirmed_absent', supportingAliases: ['src_1'],
    });

    // 空别名的 confirmed_absent 是无凭据地宣布放弃，不予采纳——同 supported 的既有口径
    const withoutAliases = applyGateAssessment(progressFromEntrance(entrance), gate([
      { id: 'd1', status: 'confirmed_absent', supportingAliases: [] },
      { id: 'd2', status: 'missing', supportingAliases: [] },
    ]), new Set([1]), 1);
    expect(withoutAliases.answerDimensions[0].status).toBe('missing');
  });

  it('confirmed_absent 可被后续 supported 覆盖（在别处找到了不是回退），反之不行', () => {
    const absent = applyGateAssessment(progressFromEntrance(entrance), gate([
      { id: 'd1', status: 'confirmed_absent', supportingAliases: ['src_1'] },
      { id: 'd2', status: 'missing', supportingAliases: [] },
    ]), new Set([1]), 1);

    const found = applyGateAssessment(absent, gate([
      { id: 'd1', status: 'supported', supportingAliases: ['src_2'] },
      { id: 'd2', status: 'missing', supportingAliases: [] },
    ]), new Set([1, 2]), 2);
    expect(found.answerDimensions[0].status).toBe('supported');

    // supported 不会退回 confirmed_absent
    const backwards = applyGateAssessment(found, gate([
      { id: 'd1', status: 'confirmed_absent', supportingAliases: ['src_1'] },
      { id: 'd2', status: 'missing', supportingAliases: [] },
    ]), new Set([1, 2]), 3);
    expect(backwards.answerDimensions[0].status).toBe('supported');
  });

  it('快照里 confirmed_absent 原样带出，且不进 openRequiredGapIds（不再被建议检索）', () => {
    const progress = applyGateAssessment(progressFromEntrance(entrance), gate([
      { id: 'd1', status: 'confirmed_absent', supportingAliases: ['src_1'] },
      { id: 'd2', status: 'missing', supportingAliases: [] },
    ]), new Set([1]), 1);
    const snapshot = canonicalProgressSnapshotOf(progress);
    expect(snapshot.dimensions[0]).toMatchObject({
      status: 'confirmed_absent', supportingAliases: ['src_1'],
    });
    expect(snapshot.openRequiredGapIds).toEqual(['d2']);
  });

  it('confirmed_absent 不被归约成 blocked：来源穷尽时也保持自己的状态与文案语义', () => {
    const progress = applyGateAssessment(progressFromEntrance(entrance), gate([
      { id: 'd1', status: 'confirmed_absent', supportingAliases: ['src_1'] },
      { id: 'd2', status: 'missing', supportingAliases: [] },
    ]), new Set([1]), 1);
    const snapshot = canonicalProgressSnapshotOf(progress, { allSourcesExhausted: true });
    expect(snapshot.dimensions[0].status).toBe('confirmed_absent');
    expect(snapshot.dimensions[0]).not.toHaveProperty('blockedReason');
    expect(snapshot.dimensions[1].status).toBe('blocked');
  });
});
