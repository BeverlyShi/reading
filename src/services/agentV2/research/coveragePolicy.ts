/**
 * research/coveragePolicy.ts — Coverage Policy Gate（方案 §3.7 / §五-阶段5 第 1/3/4/5 项）
 *
 * coverage 任务的完成判定是复合的：
 *
 *   可以完成 = Semantic Sufficiency Gate 通过 AND Coverage Policy Gate 通过
 *
 * 本文件是后半句的**全部**实现，且不含任何模型调用（§2.2「不将来源覆盖完全交给模型判断」）：
 * required unit 由冻结契约 + 目录结构确定性展开，unit 状态由登记簿里的结构化候选事实派生。
 *
 * ── 遍历单元（required unit）的确定性定义 ──
 * 与 bootstrap 的 scope 展开**同源**（tools/coverageBooks.ts 的 resolveCoverageScope /
 * loadStructure / contentChapters），不另立第二份目录解析：
 *  1. 精确 section：resolveCoverageScope 已在冻结契约里把 section 展开成成员章节 ref，
 *     故落到规则 2；
 *  2. 章节列表（scope 里有 chapter ref）：逐章一个单元；
 *  3. 全书 + 层级目录（顶层条目带 subitems）：每个 top-level part/section 一个单元，
 *     成员 = 该子树映射到的真实正文章节；顶层裸章节各自成单元；
 *  4. 全书 + 扁平目录：正文章节按 summary_order 均分成至多 COVERAGE_FLAT_TOC_BUCKETS 个
 *     连续桶，每桶一个单元（稳定分桶政策——桶数固定、切分只依赖章节序，跨进程重放恒等）；
 *  5. 多本书：每本书各自按 3/4 展开；结构读不出来的书退化为「整书一个单元」。
 *
 * ── 单元状态（§3.7 的 unread | partial | complete）──
 * 只认登记簿里的可引用候选（EvidenceCandidate），按 coverageUnitRef 归属：
 *  - unread：该单元的成员章节一条候选都没有；
 *  - partial：只有结构性候选（contentKind='skeleton'，即骨架逐章条目）或只覆盖了部分成员章节；
 *  - complete：每个成员章节都有正文候选（contentKind='body'）。
 *
 * ── 遍历政策（Coverage Policy Gate 的通过条件）──
 * **不留未触达单元**：`requiredUnits.every(unit => unit.status !== 'unread')`。
 *
 * 为什么不是「每个单元都 complete」：那条更严的政策在长书上不可达（补搜预算只有
 * COVERAGE_SEARCH_CALLS_BUDGET=4 次，见 limits.ts），会把所有 coverage 会话推向 guard 收口的
 * partial，属于行为回归；而正文深度本就是 Semantic Gate 的职责——复合判定的分工是「Policy 管
 * 遍历完整性，Gate 管语义充分性」，不该由 Policy 越权替 Gate 判断内容够不够。
 * 这条政策仍然有牙：骨架只覆盖前 30 章（SKELETON_MAX_CHAPTERS）、低信息量目录降级分支只读
 * 引言/首章、精确章节读取失败——这些情况下都会留下 unread 单元，必须继续取证才允许 complete，
 * 正是现状「部分板块零证据却照样收口」的那类问题。
 */

import { chapterRef, parseRef, type TaskContract } from '../protocol';
import type { EvidenceCandidate } from './evidenceRevision';
import {
  contentChapters,
  flattenToc,
  hrefMatches,
  loadStructure as loadStructureDefault,
  type BookStructure,
} from './tools/coverageBooks';

/** 扁平目录的稳定分桶数：章节数 ≤ 桶数时逐章成桶，否则均分成这么多个连续桶。 */
export const COVERAGE_FLAT_TOC_BUCKETS = 6;

/**
 * 一个遍历单元。`ref` 是单元身份：单章单元恒是 chapterRef（与候选的 coverageUnitRef 同一把
 * 钥匙），分组单元（part/桶/整书）用组内第一个成员的 ref——单元身份必须由结构确定性派生，
 * 不能用「第 N 组」这种依赖遍历顺序的合成串。
 */
export interface CoverageUnit {
  ref: string;
  label: string;
  /** 组成该单元的章节 ref。整书兜底单元（结构读不出）为空数组，按书级归属判定。 */
  memberRefs: string[];
  /** 该单元所属书的 bookRef，供整书兜底单元的候选归属与取证动作的 targetRefs 使用。 */
  bookRef: string;
}

export type CoverageUnitStatus = 'unread' | 'partial' | 'complete';

/** §3.7 的 CoverageSnapshot：只有 ref 与 status 两列，是 units + 候选事实的投影。 */
export interface CoverageSnapshot {
  requiredUnits: Array<{ ref: string; status: CoverageUnitStatus }>;
}

export interface CoverageStructureDeps {
  loadStructure(bookId: string): Promise<BookStructure | null>;
}

/** 章节列表 → 逐章单元（规则 2，也是 section 展开后的形态）。 */
function chapterUnits(refs: string[]): CoverageUnit[] {
  const units: CoverageUnit[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const parsed = parseRef(ref);
    if (parsed?.kind !== 'chapter' || seen.has(ref)) continue;
    seen.add(ref);
    units.push({
      ref,
      label: parsed.extra ?? ref,
      memberRefs: [ref],
      bookRef: `book:${parsed.id}`,
    });
  }
  return units;
}

/** 层级目录：顶层条目（含子树）各成一个单元；成员按 href 映射到真实正文章节。 */
function hierarchicalUnits(structure: BookStructure): CoverageUnit[] {
  const content = contentChapters(structure);
  const units: CoverageUnit[] = [];
  for (const item of structure.toc) {
    const hrefs = [item, ...flattenToc(item.subitems ?? [])].map(entry => entry.href);
    const members = content.filter(chapter => hrefs.some(href => hrefMatches(chapter.href, href)));
    if (members.length === 0) continue;
    const memberRefs = members.map(chapter => chapterRef(structure.bookId, chapter.href));
    units.push({
      ref: memberRefs[0],
      label: item.label.trim() || memberRefs[0],
      memberRefs,
      bookRef: `book:${structure.bookId}`,
    });
  }
  return units;
}

/** 扁平目录：正文章节按序均分成至多 COVERAGE_FLAT_TOC_BUCKETS 个连续桶（稳定分桶政策）。 */
function bucketedUnits(structure: BookStructure): CoverageUnit[] {
  const content = contentChapters(structure);
  if (content.length === 0) return [];
  const bucketCount = Math.min(COVERAGE_FLAT_TOC_BUCKETS, content.length);
  const size = Math.ceil(content.length / bucketCount);
  const units: CoverageUnit[] = [];
  for (let start = 0; start < content.length; start += size) {
    const members = content.slice(start, start + size);
    const memberRefs = members.map(chapter => chapterRef(structure.bookId, chapter.href));
    units.push({
      ref: memberRefs[0],
      label: members[0].title?.trim() || memberRefs[0],
      memberRefs,
      bookRef: `book:${structure.bookId}`,
    });
  }
  return units;
}

/** 一本书的单元展开：层级目录优先，拿不出层级单元时退到稳定分桶。 */
function unitsOfBook(structure: BookStructure): CoverageUnit[] {
  const hierarchical = structure.toc.some(item => (item.subitems?.length ?? 0) > 0)
    ? hierarchicalUnits(structure)
    : [];
  return hierarchical.length > 0 ? hierarchical : bucketedUnits(structure);
}

/**
 * 冻结契约 → required unit 列表（§3.7）。coverage 之外的证据目标恒返回空数组：Coverage Policy
 * 只约束 coverage 任务，relevance 的判定链一个字不变。
 *
 * 结构读取失败（书已删除 / 目录为空 / DB 不可用）时该书退化为「整书一个单元」（memberRefs 空），
 * 判定只看「这本书有没有取到证据」——不静默丢掉这本书，也不假装知道它的章节结构。
 */
export async function deriveCoverageUnits(
  contract: TaskContract,
  deps: Partial<CoverageStructureDeps> = {},
): Promise<CoverageUnit[]> {
  if ((contract.evidenceGoal ?? 'relevance') !== 'coverage') return [];
  if (contract.resolvedScope.status !== 'resolved') return [];
  const loadStructure = deps.loadStructure ?? loadStructureDefault;

  const refs = contract.resolvedScope.targets.map(target => target.ref);
  const chapterRefs = refs.filter(ref => parseRef(ref)?.kind === 'chapter');
  if (chapterRefs.length > 0) return chapterUnits(chapterRefs);

  const bookIds = [...new Set(refs
    .map(ref => parseRef(ref))
    .filter(parsed => parsed?.kind === 'book')
    .map(parsed => parsed!.id))];
  const units: CoverageUnit[] = [];
  for (const bookId of bookIds) {
    let structure: BookStructure | null = null;
    try {
      structure = await loadStructure(bookId);
    } catch (error) {
      // 结构取数失败不阻断研究：退化成整书单元，并把失败如实留在日志里。
      console.warn(`[agentV2] Coverage Policy 读取书结构失败（book=${bookId}）：`, error);
    }
    const expanded = structure ? unitsOfBook(structure) : [];
    if (expanded.length > 0) {
      units.push(...expanded);
      continue;
    }
    units.push({
      ref: `book:${bookId}`,
      label: structure?.title ?? `book:${bookId}`,
      memberRefs: [],
      bookRef: `book:${bookId}`,
    });
  }
  return units;
}

/** 该候选属于这个单元吗：分组单元按成员章节 ref，整书兜底单元按候选的来源书 ref。 */
function belongsTo(unit: CoverageUnit, candidate: EvidenceCandidate): boolean {
  if (unit.memberRefs.length === 0) return candidate.sourceRef === unit.bookRef;
  return Boolean(candidate.coverageUnitRef && unit.memberRefs.includes(candidate.coverageUnitRef));
}

function statusOf(unit: CoverageUnit, candidates: readonly EvidenceCandidate[]): CoverageUnitStatus {
  const own = candidates.filter(candidate => belongsTo(unit, candidate));
  if (own.length === 0) return 'unread';
  const bodyRefs = new Set(own
    .filter(candidate => candidate.contentKind === 'body')
    .map(candidate => candidate.coverageUnitRef ?? unit.ref));
  if (unit.memberRefs.length === 0) return bodyRefs.size > 0 ? 'complete' : 'partial';
  return unit.memberRefs.every(ref => bodyRefs.has(ref)) ? 'complete' : 'partial';
}

/** units + 登记簿候选 → §3.7 的快照投影。 */
export function coverageSnapshotOf(
  units: readonly CoverageUnit[],
  candidates: readonly EvidenceCandidate[],
): CoverageSnapshot {
  return {
    requiredUnits: units.map(unit => ({ ref: unit.ref, status: statusOf(unit, candidates) })),
  };
}

/**
 * Coverage Policy Gate 的裁决：不留未触达单元即通过。单元列表为空（非 coverage 任务、
 * scope 不可解析）时恒通过——「无 required unit」不能变成永不满足的完成条件；coverage 任务
 * 拿不出 scope 的情形由 Probe 入口一致性校验拦在研究之前（probe/normalize.ts §3.7 末段）。
 */
export function coveragePolicyPassed(snapshot: CoverageSnapshot): boolean {
  return snapshot.requiredUnits.every(unit => unit.status !== 'unread');
}

/**
 * 下一步该补哪些单元（insufficient 时的确定性取证驱动，§五-阶段5 第 6 项）：
 * unread 优先（政策未通过的直接原因），其次是只有结构性证据的 partial 单元（语义侧需要正文）。
 * 顺序恒定（units 的展开序），因此同一份事实在任何一轮、任何进程里都得到同一批目标。
 */
export function nextCoverageUnits(
  units: readonly CoverageUnit[],
  snapshot: CoverageSnapshot,
  limit: number,
): CoverageUnit[] {
  const statusByRef = new Map(snapshot.requiredUnits.map(unit => [unit.ref, unit.status]));
  const unread = units.filter(unit => statusByRef.get(unit.ref) === 'unread');
  const partial = units.filter(unit => statusByRef.get(unit.ref) === 'partial');
  return [...unread, ...partial].slice(0, Math.max(0, limit));
}

// ── Semantic Gate 的 coverage 候选分层（§3.7 五条规则）───────────────────────

/**
 * 一批送进 Semantic Gate 的候选。批次身份 `batchId` 参与 Gate operation 的幂等键
 * （`{revisionId, taskContractHash, batchId}`，§3.3/§3.9），因此必须只由确定性事实派生：
 * 这里取批次序号，批次划分本身由下面的分层算法唯一确定。
 */
export interface CoverageCandidateBatch {
  batchId: string;
  candidates: EvidenceCandidate[];
}

/**
 * `gap × coverageUnitRef` 分层选择（§3.7 五条规则的实现）：
 *
 *  1. 每个已 supported required gap 保留至少一个 canonical alias —— pinned，每批都带上，
 *     否则模型会因为看不到支撑证据而把已确认的维度重新判成 missing；
 *  2. 每个开放 gap 优先当前 revision 中的新正文证据 —— 组内排序把 revision 新增排在前面；
 *  3. 每个 coverage unit 每批至多一个内容型候选 —— 按单元分组后逐层取第 k 条，同层内单元互异；
 *  4. 骨架占位（contentKind='skeleton'）不算语义证据 —— 直接排除在候选池外（它只进
 *     Coverage Policy 的单元状态判定）；
 *  5. 必选代表超过输入上限时切确定性批次 —— 同层内超过容量再按顺序切，批次序号即 batchId。
 *
 * 没有 coverageUnitRef 的候选（web、旧候选）各自单独成组：等价于「每条都是自己的单元」，
 * 不会因为共享一个 undefined 键而被压成一条。
 */
export function coverageCandidateBatches(input: {
  candidates: readonly EvidenceCandidate[];
  /** 本 revision 新增的别名（排序优先级，规则 2） */
  newAliases: readonly string[];
  /** canonical 已 supported required 维度的代表别名（规则 1） */
  pinnedAliases: readonly string[];
  maxPerBatch: number;
}): CoverageCandidateBatch[] {
  const byAlias = new Map(input.candidates.map(candidate => [candidate.alias, candidate]));
  const newAliases = new Set(input.newAliases);
  const pinned = [...new Set(input.pinnedAliases)]
    .map(alias => byAlias.get(alias))
    .filter((candidate): candidate is EvidenceCandidate => Boolean(candidate)
      && candidate!.contentKind === 'body');

  const pinnedAliases = new Set(pinned.map(candidate => candidate.alias));
  const pool = input.candidates
    .filter(candidate => candidate.contentKind === 'body' && !pinnedAliases.has(candidate.alias))
    .slice()
    .sort((a, b) => {
      const freshness = Number(newAliases.has(b.alias)) - Number(newAliases.has(a.alias));
      return freshness !== 0 ? freshness : a.alias.localeCompare(b.alias);
    });

  // 按单元分组（无单元 ref 的各自成组），组内保持上面的排序。
  const groups = new Map<string, EvidenceCandidate[]>();
  for (const candidate of pool) {
    const key = candidate.coverageUnitRef ?? `alias:${candidate.alias}`;
    const group = groups.get(key) ?? [];
    group.push(candidate);
    groups.set(key, group);
  }

  const capacity = Math.max(1, input.maxPerBatch - pinned.length);
  const depth = Math.max(0, ...[...groups.values()].map(group => group.length));
  const batches: CoverageCandidateBatch[] = [];
  for (let layer = 0; layer < depth; layer += 1) {
    const layerCandidates = [...groups.values()]
      .map(group => group[layer])
      .filter((candidate): candidate is EvidenceCandidate => Boolean(candidate));
    // 同一层内单元互异（规则 3）；一层装不下就顺序再切，切出来的每批仍然单元互异。
    for (let start = 0; start < layerCandidates.length; start += capacity) {
      batches.push({
        batchId: `b${batches.length}`,
        candidates: [...pinned, ...layerCandidates.slice(start, start + capacity)],
      });
    }
  }
  if (batches.length === 0 && pinned.length > 0) {
    batches.push({ batchId: 'b0', candidates: [...pinned] });
  }
  return batches;
}
