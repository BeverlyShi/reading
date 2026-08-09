/**
 * research/researchOutcome.ts — 结构化 ResearchOutcome 的组装与兼容派生（阶段 4 WP-12，§3.8）
 *
 * 研究环退出时先由**代码**形成结构化结果，再交给唯一的 Compose/Packager 成文——不新增一次
 * 位于 Compose 之前的模型调用。两个入口：
 *
 *  - `buildResearchOutcome`：新运行的组装点（research/loopLand.ts landSubmitAnswer），事实全部
 *    取自本轮已有的真值（提交参数、本轮 Gate 判定、canonical progress、收口维度）；
 *  - `researchOutcomeFromSession`：老 operation（WP-12 之前落库，answer_submitted 里没有这一段）
 *    与恢复路径的兼容派生，只用会话列 + transcript 这些一定存在的事实。
 *
 * `submissionOrigin`（谁提交的）与 `packageTrigger`（为何退出研究）刻意分成两个字段：前者是
 * 产物出身，后者是退出矩阵的行号，混成一个枚举就会让「Gate 判足的正常出口」和「协议失败兜底」
 * 在下游长得一样（方案 §3.8 明确点名的旧缺陷）。
 */

import type {
  GateAssessmentRecord,
  PackageTrigger,
  ResearchOutcome,
  ResearchProgress,
  ResearchSessionV2,
  SubmissionOrigin,
  SubmitAnswerArgs,
  TranscriptEntry,
} from '../protocol';

/**
 * 支撑本次结果的别名：优先取 canonical progress 的 supportingAliases 并集（这是受校验的
 * 「哪条证据支持哪个 required 维度」事实）；progress 不可用（系统代提交、旧 transcript）时
 * 退化为提交草稿自带的引文依据别名——那是这份答案实际依据的材料，不是猜测。
 */
function evidenceAliasesOf(
  progress: ResearchProgress | undefined,
  args: Pick<SubmitAnswerArgs, 'citationQuotes'>,
): string[] {
  const fromProgress = progress
    ? [...new Set(progress.answerDimensions.flatMap(dimension => dimension.supportingAliases))]
    : [];
  if (fromProgress.length > 0) return fromProgress;
  return [...new Set((args.citationQuotes ?? []).map(quote => quote.alias))];
}

export interface BuildResearchOutcomeInput {
  args: Pick<SubmitAnswerArgs, 'coverage' | 'limitations' | 'citationQuotes'>;
  submissionOrigin: SubmissionOrigin;
  /**
   * 调用方（loopDriver 的退出计划 / systemForcedSubmit）显式给出的退出矩阵行；缺省时按
   * 「本轮是否强制收口」推断——resume 补执行一轮旧 assistant 记录时只剩这一条事实可用。
   */
  packageTrigger?: PackageTrigger;
  forced: boolean;
  /** 收口那一轮的受校验 Gate 判定（有才带，不伪造） */
  assessment?: GateAssessmentRecord;
  progress?: ResearchProgress;
}

export function buildResearchOutcome(input: BuildResearchOutcomeInput): ResearchOutcome {
  return {
    status: input.args.coverage,
    ...(input.assessment ? { assessment: input.assessment } : {}),
    evidenceAliases: evidenceAliasesOf(input.progress, input.args),
    limitations: input.args.limitations ?? [],
    submissionOrigin: input.submissionOrigin,
    packageTrigger: input.packageTrigger ?? (input.forced ? 'guard_limit' : 'gate_sufficient'),
  };
}

/**
 * 老会话/老 operation 的确定性兼容派生（不迁移数据，不猜）：
 *  - `closureReason='semantic_sufficient'` ⇒ 语义判足退出 → gate_sufficient；
 *  - 其余 closureReason（预算/轮次/墙钟/来源耗尽/缺口判死…）都是 guard 收口 → guard_limit；
 *  - 没有 closureReason 却是系统代提交 ⇒ 只可能来自协议失败兜底 → protocol_fallback；
 *  - 都不是（模型自主提交）⇒ gate_sufficient。
 */
export function packageTriggerFromSession(session: ResearchSessionV2, origin: SubmissionOrigin): PackageTrigger {
  if (session.closureReason === 'semantic_sufficient') return 'gate_sufficient';
  if (session.closureReason) return 'guard_limit';
  return origin === 'system_fallback' ? 'protocol_fallback' : 'gate_sufficient';
}

/** transcript 里最后一条带 Gate 判定的 assistant 记录——收口轮的判定就落在它上面 */
function latestGateAssessment(transcript: TranscriptEntry[]): GateAssessmentRecord | undefined {
  let latest: GateAssessmentRecord | undefined;
  let latestTurn = -1;
  for (const entry of transcript) {
    if (entry.kind !== 'assistant' || !entry.gateAssessment) continue;
    if (entry.turnIndex >= latestTurn) {
      latest = entry.gateAssessment;
      latestTurn = entry.turnIndex;
    }
  }
  return latest;
}

export interface ResearchOutcomeFromSessionInput {
  session: ResearchSessionV2;
  transcript: TranscriptEntry[];
  submissionOrigin: SubmissionOrigin;
  args: Pick<SubmitAnswerArgs, 'coverage' | 'limitations' | 'citationQuotes'>;
  progress?: ResearchProgress;
}

export function researchOutcomeFromSession(input: ResearchOutcomeFromSessionInput): ResearchOutcome {
  const assessment = latestGateAssessment(input.transcript);
  return {
    status: input.args.coverage,
    ...(assessment ? { assessment } : {}),
    evidenceAliases: evidenceAliasesOf(input.progress, input.args),
    limitations: input.args.limitations ?? [],
    submissionOrigin: input.submissionOrigin,
    packageTrigger: packageTriggerFromSession(input.session, input.submissionOrigin),
  };
}
