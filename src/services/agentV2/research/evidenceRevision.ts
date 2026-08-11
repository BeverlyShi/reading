/**
 * research/evidenceRevision.ts — Evidence Revision 的确定性派生（方案 §3.3 / §五-阶段2 第 1-3 项）
 *
 * Gate 的触发单位从「最近一个产出别名的 search source turn」升级为 Evidence Revision：
 * 任何工具（search_books / search_web / read_page）只要往登记簿里新增了可引用别名，就形成一个
 * 新 revision，Gate 对它评估一次且仅一次；空结果、被拒调用、与登记簿完全重复的结果不产生新
 * revision，因此不会带来第二次模型请求。
 *
 * 事实来源（全部是登记簿里的结构化记录，不碰展示文本）：
 *  - 候选本身 = registry.citableCandidatesForSession 的 SearchCandidateRecord；
 *  - 别名 = aliasFor(aliasOrdinal)，登记时单调递增分配，天然是「证据版本」的序；
 *  - 产出工具 = 候选记录自身（book 只可能来自 search_books；web 按 origin 区分检索摘要与读页
 *    抽取），不需要回查 attempt 行；
 *  - 轮次 = 可选的 aliasOrdinal → turnIndex 映射（registryAttemptStore.candidateAcquisitionTurns，
 *    候选 ⋈ attempt 的 join），只用来切分「哪些别名属于同一批」。
 *
 * WP-9（Gate 输出升级成 search | expand_page 结构化 intent）已接上这道接缝：
 * `expand_page.targetAlias` 是否属于当前 registry、来源是不是 web、有没有读过，全部由 candidates
 * 的 alias/sourceType/producer/sourceRef 判定（见 sufficiencyCheckpoint.ts
 * expandablePageAliasesOf）。WP-10 之后「这个动作是谁发起的」由 transcript 上的
 * TranscriptToolCall.acquisition 承载（AcquisitionOrigin），与这里的 producedBy（这批证据是
 * 哪个工具产出的）是两件事：前者是动作出身，后者是证据出身，不要互相替代。
 *
 * 幂等哲学（同 loopGuard.ts / loopPhases.ts 头注释）：id 只由「会话 + 任务契约 + 该 revision
 * 的可引用别名集合」确定性派生，跨进程重建同一份登记簿必得同一个 id——Gate operation 的幂等键
 * 因此在崩溃恢复后仍然命中，不会重复问判官。轮次映射缺席（依赖未接线的旧装配/测试夹具）时，
 * 全部候选退化成单个 revision：**最新 revision 的 id 与完整派生逐字相同**（id 不含轮次），
 * 只有中间链路、newAliases 与 sourceTurnIds 降级，触发语义不受影响。
 */

import { aliasFor, type SearchCandidateRecord, type TaskContract } from '../protocol';
import { argsFingerprint, fnv1a } from './actionId';
import { readPublishedAt } from './tools/toolResultView';

export type EvidenceProducer = 'search_books' | 'search_web' | 'read_page';

/** producedBy 的稳定顺序，避免同一批证据因遍历顺序不同产出不同数组 */
const PRODUCER_ORDER: EvidenceProducer[] = ['search_books', 'search_web', 'read_page'];

export interface EvidenceCandidate {
  alias: string;
  sourceType: 'book' | 'web';
  excerpt: string;
  sourceRef: string;
  /**
   * coverage 遍历单元的稳定 ref，恒是 `chapter:<bookId>:<spine href>`（chapterRef）。
   *
   * 阶段 5（§3.7）接通了事实来源：章节 href 本来就在链路上游存在（语义检索命中的
   * chapter_chunks.chapter_href、coverage bootstrap 的目录章节 href），只是此前在
   * NormalizedSearchResult → 登记簿这一段被丢掉了，于是 WP-8 只能留空。现在它随
   * `sourceFacts.coverageUnitRef` 落库（sourceFacts 是 JSON blob，无 schema 变更），
   * 这里原样读回——不从 chapterTitle 反推、不按顺序编号臆造。
   *
   * 缺省的三种情形：web 候选、章节 href 未带出的旧候选、无章节结构的书。缺省即
   * 「不归属任何遍历单元」，Coverage Policy 不把它算作任何单元的覆盖证据。
   */
  coverageUnitRef?: string;
  /**
   * 产出这条候选的工具（producerOf 的逐条结果）。§3.3 的字段表里没有它，但派生过程本来就要
   * 算——revision.producedBy 就是它按批去重的结果。WP-9 的 expand_page 校验必须把「web 检索
   * 摘要」和「已经是读页产物的段落」分开（前者可精读、后者不可），只看 sourceType 分不出来。
   */
  producer: EvidenceProducer;
  /**
   * body=可支撑事实性主张的正文；skeleton=coverage 骨架逐章条目（章节标题 + 随机首段，
   * 登记时打的 sourceFacts.structuralSample 标记，见 toolExecutor.ts claimCandidateForResult）。
   * 与 loopDriver 系统代提交的过滤口径同源，不另立第二套判定。
   */
  contentKind: 'body' | 'skeleton';
  /**
   * 特斯拉方案 3：网页候选的发布日期（登记簿 sourceFacts.publishedAt，读取口径与模型可见候选
   * 同源，见 tools/toolResultView.readPublishedAt）。只对 web 候选可能存在——Gate 靠它做
   * 「证据日期 vs 需求日期」的硬对比，缺省时渲染成 [日期未知]，不得被当成"新证据"。
   */
  publishedAt?: string;
}

export interface EvidenceRevision {
  id: string;
  /**
   * 该 revision 时点上**全部**可引用候选（不只是本批新增），按 alias 序号升序去重——Gate 判
   * 充分性要看全量证据，只给增量会让它反复判"不足"。本批新增见 newAliases。
   */
  candidates: EvidenceCandidate[];
  producedBy: EvidenceProducer[];
  sourceTurnIds: string[];
  createdAt: string;
  /**
   * 本 revision 相对上一个 revision 新增的别名（§3.3 的「新增至少一个可引用 alias」）。
   * 不在 §3.3 列出的字段里，但派生过程本来就要算它：Gate 输入在 MAX_CANDIDATES 截断时必须
   * 优先保住新证据，没有这个集合就只能按别名序截断、把最新一批挤掉。
   */
  newAliases: string[];
}

export interface DeriveEvidenceRevisionsInput {
  researchSessionId: string;
  /** taskContractHashOf(session.contract)，把冻结契约绑进 revision 身份（§3.9 幂等键） */
  taskContractHash: string;
  /** registry.citableCandidatesForSession 的原样结果；非 citable 的候选不构成 revision */
  candidates: SearchCandidateRecord[];
  /** aliasOrdinal → 产出它的 turnIndex；缺席时全部候选退化成一个 revision（见头注释） */
  turnByAlias?: ReadonlyMap<number, number>;
  /** 派生值不落库，createdAt 只服务展示与 Trace，不参与 id */
  now?: string;
}

/**
 * 冻结任务契约的确定性哈希：键排序 JSON + FNV-1a（复用 actionId.ts 的同一套指纹，
 * 不再引入第二种哈希）。契约在会话创建时冻结，run 与 resume 读到的是同一份，因此
 * 跨进程恒等。
 */
export function taskContractHashOf(contract: TaskContract): string {
  return argsFingerprint(contract as unknown as Record<string, unknown>);
}

/**
 * 候选的产出工具。book 候选只可能来自 search_books（含 coverage 结构 bootstrap）；web 候选
 * 按登记时固化的 origin 区分——'read_page' 是读页抽取段落，其余（含旧数据的 undefined，
 * 按 'search' 语义处理，见 SearchCandidateRecord.origin 注释）都是 search_web 摘要。
 */
export function producerOf(candidate: SearchCandidateRecord): EvidenceProducer {
  if (candidate.sourceType === 'book') return 'search_books';
  return candidate.origin === 'read_page' ? 'read_page' : 'search_web';
}

function sourceRefOf(candidate: SearchCandidateRecord): string {
  const facts = candidate.sourceFacts as { bookRef?: unknown; url?: unknown };
  const ref = candidate.sourceType === 'book' ? facts.bookRef : facts.url;
  return typeof ref === 'string' ? ref : '';
}

/** 登记簿事实里的遍历单元 ref；非字符串（旧候选/web）一律缺省，不猜。 */
function coverageUnitRefOf(candidate: SearchCandidateRecord): string | undefined {
  const ref = (candidate.sourceFacts as { coverageUnitRef?: unknown }).coverageUnitRef;
  return typeof ref === 'string' && ref.trim() ? ref : undefined;
}

function evidenceCandidateOf(candidate: SearchCandidateRecord): EvidenceCandidate {
  const coverageUnitRef = coverageUnitRefOf(candidate);
  // book 候选不读日期：书没有发布日期语义，硬塞一个只会让判官拿它跟提问日期比。
  const publishedAt = candidate.sourceType === 'web' ? readPublishedAt(candidate.sourceFacts) : undefined;
  return {
    alias: aliasFor(candidate.aliasOrdinal),
    sourceType: candidate.sourceType,
    excerpt: candidate.snippet,
    sourceRef: sourceRefOf(candidate),
    ...(coverageUnitRef ? { coverageUnitRef } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    producer: producerOf(candidate),
    contentKind: candidate.sourceFacts.structuralSample === true ? 'skeleton' : 'body',
  };
}

/**
 * revision id = hash(会话, 任务契约, 证据版本)。「证据版本」取该 revision 的可引用别名序号
 * 升序串——登记簿只增不减、别名单调分配，所以两个不同 revision 的别名集合必然不同，同一份
 * 登记簿在任何进程里都算出同一个 id。
 */
function revisionIdOf(researchSessionId: string, taskContractHash: string, aliasOrdinals: number[]): string {
  return `rev_${fnv1a(`${researchSessionId}:${taskContractHash}:${aliasOrdinals.join(',')}`)}`;
}

/**
 * 登记簿快照 → 完整 revision 链（时间序，最后一个是当前 revision）。
 *
 * 切分规则：按「产出它的取证轮次」把可引用别名分批，每一批构成一个 revision——同一轮里的多条
 * 并行调用属于同一次取证尝试（§3.6 一轮一次结果归类），合并成一个 revision，Gate 只跑一次。
 * 一轮没有新增可引用别名（空结果 / 被拒 / 命中登记簿已有候选而复用旧别名）时不产生批次，
 * 于是当前 revision 仍是上一个——这正是「复用上一 revision、不触发第二次 Gate」的实现。
 */
export function deriveEvidenceRevisions(input: DeriveEvidenceRevisionsInput): EvidenceRevision[] {
  const { researchSessionId, taskContractHash, turnByAlias, now } = input;
  const citable = input.candidates
    .filter(candidate => candidate.citable)
    .slice()
    // 排序不依赖存储层的 ORDER BY：跨进程重建必须逐字得到同一批次划分与同一个 id。
    .sort((a, b) => a.aliasOrdinal - b.aliasOrdinal);
  if (citable.length === 0) return [];

  // 轮次未知（映射缺席或该候选没有 attempt 行）的一律归到 -1 批，排在最前：它们是最早的
  // 既有证据，合成一个初始 revision，不会把后来的批次搅乱。
  const batches = new Map<number, SearchCandidateRecord[]>();
  for (const candidate of citable) {
    const turnIndex = turnByAlias?.get(candidate.aliasOrdinal) ?? -1;
    const batch = batches.get(turnIndex) ?? [];
    batch.push(candidate);
    batches.set(turnIndex, batch);
  }

  const createdAt = now ?? '';
  const revisions: EvidenceRevision[] = [];
  const cumulative: SearchCandidateRecord[] = [];
  for (const turnIndex of [...batches.keys()].sort((a, b) => a - b)) {
    const batch = batches.get(turnIndex)!;
    cumulative.push(...batch);
    const producers = new Set(batch.map(producerOf));
    revisions.push({
      id: revisionIdOf(researchSessionId, taskContractHash, cumulative.map(c => c.aliasOrdinal)),
      candidates: cumulative.map(evidenceCandidateOf),
      producedBy: PRODUCER_ORDER.filter(producer => producers.has(producer)),
      sourceTurnIds: turnIndex >= 0 ? [`turn:${turnIndex}`] : [],
      createdAt,
      newAliases: batch.map(c => aliasFor(c.aliasOrdinal)),
    });
  }
  return revisions;
}

/** 当前 revision（= 链上最后一个）；一条可引用候选都没有时没有 revision。 */
export function latestEvidenceRevision(input: DeriveEvidenceRevisionsInput): EvidenceRevision | undefined {
  const revisions = deriveEvidenceRevisions(input);
  return revisions[revisions.length - 1];
}
