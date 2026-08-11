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
 * 「哪条证据支持哪个 required 维度」事实），只并入 status=supported 的维度——missing 维度
 * 理论上应恒为空 supportingAliases（progressFromEntrance/applyGateAssessment/
 * applyResearchProgressUpdate 的既有约束），但 applyProgressProposal 的校验并不逐字禁止
 * 「仍是 missing 却带非空 supportingAliases」这一形态（只挡了别名被移除），此处显式按状态过滤，
 * 不依赖那条隐含不变量，避免未获批的杂散别名混进「支撑证据」；progress 不可用（系统代提交、
 * 旧 transcript）时退化为提交草稿自带的引文依据别名——那是这份答案实际依据的材料，不是猜测。
 */
function evidenceAliasesOf(
  progress: ResearchProgress | undefined,
  args: Pick<SubmitAnswerArgs, 'citationQuotes'>,
): string[] {
  // 主线 B：confirmed_absent 的 supportingAliases 是缺席证明摘录，同样是「这份答案实际
  // 依据的材料」（答案里那句「书中不含，去 X 网站」就是靠它成立的），一并计入；missing
  // 维度按既有口径不计入——它不承载结论，只是 compose 可引用的补充材料（见
  // composeAllowlistOf 的放行范围，两者刻意不同）。
  const fromProgress = progress
    ? [...new Set(
      progress.answerDimensions
        .filter(dimension => dimension.status === 'supported' || dimension.status === 'confirmed_absent')
        .flatMap(dimension => dimension.supportingAliases),
    )]
    : [];
  if (fromProgress.length > 0) return fromProgress;
  return [...new Set((args.citationQuotes ?? []).map(quote => quote.alias))];
}

/**
 * P3（BEV-378/380 收敛 Gate → Compose 证据 allowlist）：验证发现的组装缺陷——落 transcript
 * 的 GateAssessmentRecord 是**当轮**判定（gateAssessmentRecordOf 直接搬 Gate 本轮 result，
 * 见 research/sufficiencyCheckpoint.ts），而 canonical progress 是跨轮单调合并的累积状态
 * （research/researchProgress.ts applyGateAssessment：已 supported 的维度不因后续判定回退，
 * 别名只做并集）。分批判定（阶段 5 coverage 模式）或本轮判定未覆盖到的维度，会让「当轮原始
 * 判定」的 supported 别名并集是「canonical 累积并集」的严格子集——若不归一化就直接把当轮原始
 * assessment 存进 ResearchOutcome，会与同时算出的 evidenceAliases（canonical 口径）互相矛盾，
 * 即“混装”。这里以 canonical progress 为真值重建 assessment.dimensions（verdict/
 * evidenceRevisionId/batchId 等本轮元信息保留），不一致时打一条 console.warn 记录，供观测。
 * progress 或 assessment 任一缺席则原样返回，不生造事实。
 */
function normalizeAssessment(
  assessment: GateAssessmentRecord | undefined,
  progress: ResearchProgress | undefined,
): GateAssessmentRecord | undefined {
  if (!assessment || !progress) return assessment;
  // 主线 B：confirmed_absent 必须原样保留，不能跟着 blocked/missing 一起塌缩成 missing——
  // 它是 compose 据以如实成文（「书中不含，书引导至 X 网站」）并拿到引用的依据，塌缩掉就等于
  // 把「确认缺席」重新变回「还没搜到」，composeAllowlistOf 也就再分不出这两者。
  const canonicalDimensions = progress.answerDimensions.map(dimension => ({
    id: dimension.id,
    status: dimension.status === 'supported'
      ? ('supported' as const)
      : dimension.status === 'confirmed_absent'
        ? ('confirmed_absent' as const)
        : ('missing' as const),
    supportingAliases: [...new Set(dimension.supportingAliases)],
  }));
  const rawSupportedAliases = new Set(
    assessment.dimensions
      .filter(dimension => dimension.status === 'supported')
      .flatMap(dimension => dimension.supportingAliases),
  );
  const canonicalSupportedAliases = new Set(
    canonicalDimensions
      .filter(dimension => dimension.status === 'supported')
      .flatMap(dimension => dimension.supportingAliases),
  );
  const mismatched = rawSupportedAliases.size !== canonicalSupportedAliases.size
    || [...rawSupportedAliases].some(alias => !canonicalSupportedAliases.has(alias));
  if (mismatched) {
    console.warn(
      '[agentV2] ResearchOutcome：当轮原始 Gate 判定与 canonical progress 的 supported 别名并集不一致，'
      + '已按 canonical progress 归一化 assessment.dimensions',
      {
        evidenceRevisionId: assessment.evidenceRevisionId,
        rawSupportedAliases: [...rawSupportedAliases],
        canonicalSupportedAliases: [...canonicalSupportedAliases],
      },
    );
  }
  return { ...assessment, dimensions: canonicalDimensions };
}

/**
 * P3：Compose 证据权限的唯一计算点（C ⊆ B ⊆ A 不变量的 B）——研究判官批准可引用的别名集合。
 * 恒返回数组（不用 undefined 表达"不限制"）：调用方一律按返回值过滤，不存在"跳过过滤、
 * 整体放行全部 citable"的分支——那正是本任务要堵的洞。回退规则（按优先级，空集合语义一律是
 * 「没有任何获批证据」，不是「没有限制」）：
 *  1. 存在 canonical assessment（已经过 normalizeAssessment 归一化）→ 取全部
 *     status=supported 维度 supportingAliases 并集，哪怕并集为空——为空说明没有获批证据，
 *     调用方据此过滤出的 evidence 会是空集，自然走进既有 no_citations/no_evidence_blocked
 *     兜底路径，不得另开分支静默退回全部 citable；
 *  2. 不存在 assessment（旧会话兼容 / 系统降级出口）→ 按 evidenceAliases 过滤（可能为空）；
 *  3. 两者都没有 → 返回空数组：没有任何可验证的"已获批"事实，按 fail closed 处理为零证据，
 *     同样交给既有 blocked/fallback 路径收口，不得因为"缺信息"就放宽成不限制。
 */
export function composeAllowlistOf(outcome: Pick<ResearchOutcome, 'assessment' | 'evidenceAliases'>): string[] {
  if (outcome.assessment) {
    return [...new Set(
      outcome.assessment.dimensions
        // 主线 B：三态全部放行，不再只取 supported。原口径把「判官确实认定与该维度相关、
        // 只是没满足维度要求」的证据一并挡在 compose 之外，直接制造了两类事故：
        //  - confirmed_absent：Busy Brain 唯一维度判缺席 ⇒ allowlist 空 ⇒ compose 一条证据
        //    都看不到 ⇒ 只能写出「现有资料未提及该测试的存在」这种与事实相反的话，且零引用
        //    必然被 assertCitationConsistency 拒 ⇒ compose_unavailable ⇒ 兜底倒残渣；
        //  - missing：特斯拉想写「未找到 8/10 的数据，最近可确认 8/7 收盘 328.58」，但 8/7
        //    那条挂在 missing 维度上，compose 同样拿不到，"部分作答"在构造上不可能带引用。
        // 「有证据但不满足维度要求」与「维度完全无证据」是两回事，前者必须放行——后者本来
        // 就没有别名可放，空集语义（零获批证据）不受影响。
        .filter(dimension => dimension.status === 'supported'
          || dimension.status === 'confirmed_absent'
          || dimension.status === 'missing')
        .flatMap(dimension => dimension.supportingAliases),
    )];
  }
  return [...new Set(outcome.evidenceAliases)];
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
  const assessment = normalizeAssessment(input.assessment, input.progress);
  return {
    status: input.args.coverage,
    ...(assessment ? { assessment } : {}),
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
  const assessment = normalizeAssessment(latestGateAssessment(input.transcript), input.progress);
  return {
    status: input.args.coverage,
    ...(assessment ? { assessment } : {}),
    evidenceAliases: evidenceAliasesOf(input.progress, input.args),
    limitations: input.args.limitations ?? [],
    submissionOrigin: input.submissionOrigin,
    packageTrigger: packageTriggerFromSession(input.session, input.submissionOrigin),
  };
}
