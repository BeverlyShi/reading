/**
 * summary/scopedBuckets.ts — 滚动摘要的范围分桶：路由、桶内更新、保底裁剪（方案 §4.2）
 *
 * 为什么要分桶：给每条记忆贴一个可选 scope 标签只解决了「读」（投影时按本轮范围过滤），
 * 解决不了「写」和「裁」——activeGoal 是标量，主题 C 定了目标就把主题 A 的原地覆盖掉，事后
 * 再精确的投影也救不回一个已经不存在的值；referents 按 expression upsert，A 和 B 各自的
 * 「第二点」后者盖前者；共享预算下聊得久的主题把别的主题挤出去。**标签只管读，桶才管写。**
 *
 * 落点规则（零遗忘的前提）：拿到**非空** scope → 进对应的桶（没有就新建）；scope 为空 /
 * 查不到 → 照旧进扁平数组即会话全局桶。存量数据一条都不搬家，它们本来就在全局桶里。
 *
 * 桶内的更新语义与扁平数组逐字相同，只是作用域缩到桶内——桶只是换了个落点，不是换一套
 * 校验。constraints / corrections 不在这里出现：它们是会话级的，见 RollingSummaryState 注释。
 */

import {
  isEmptyScope,
  isValidatedPriorAnswer,
  scopeKey,
  type MemoryScope,
  type RollingSummaryState,
  type ScopedSessionMemory,
  type SummaryOpenThread,
  type SummaryReferent,
} from '../protocol';
import { estimateTokens } from '../tokens';

/**
 * 每个非空桶的保底 token 额度（**待评测校准的起点值**，不是定论）。
 *
 * 口径：保底 = max(本常量, 总预算 / 桶数)。桶多到人均低于这个数时就不再细分——再往下切，
 * 每个桶连一条完整记忆都装不下。总量因此可能略超预算，那是刻意的取舍。
 */
export const SCOPED_BUCKET_MIN_TOKENS = 120;

/** 全局桶与 scope 桶共有的字段视图：路由与裁剪只认这个形状，两种桶走同一套更新语义 */
export type MemoryBucket = Omit<ScopedSessionMemory, 'scope'>;

/** 桶内裁剪序：先丢易重建的指代/线程，再丢背景与决定，最后才动旧回答（同 HARD_TRIM_ORDER 精神） */
const BUCKET_TRIM_ORDER = ['referents', 'openThreads', 'userProvidedContext', 'decisions', 'priorAnswers'] as const;

/** 全局桶 + 各 scope 桶。凡是「这条 ref 我们自己写过没有」这类与范围无关的问题都扫全部桶 */
export function allBuckets(state: RollingSummaryState): MemoryBucket[] {
  return [state, ...(state.scopedMemories ?? [])];
}

function countEntries(bucket: MemoryBucket): number {
  return bucket.userProvidedContext.length + bucket.decisions.length + bucket.referents.length
    + bucket.priorAnswers.length + bucket.openThreads.length;
}

/** 找到 key 匹配的桶，没有就新建一个（key 语义见 protocol/context.ts 的 scopeKey） */
function bucketFor(state: RollingSummaryState, scope: MemoryScope): ScopedSessionMemory {
  const buckets = state.scopedMemories ?? (state.scopedMemories = []);
  const key = scopeKey(scope);
  const found = buckets.find(bucket => scopeKey(bucket.scope) === key);
  if (found) return found;
  const created: ScopedSessionMemory = {
    scope,
    userProvidedContext: [], decisions: [], referents: [], priorAnswers: [], openThreads: [],
  };
  buckets.push(created);
  return created;
}

export interface RoutedMemory {
  /** 这条记忆该落的桶（取值时才建桶：只盖章不入桶的一路——如约束——不该凭空造出空桶） */
  readonly bucket: MemoryBucket;
  /** 盖章：非空 scope 时给条目补上 scope 字段（约束的资料归属字段叫 memoryScope，故 key 可换） */
  stamp: <T extends object>(item: T, key?: 'scope' | 'memoryScope') => T;
}

/**
 * 造本轮的记忆路由器：按来源消息回查范围，定出「落哪个桶 + 盖什么章」。章仍然照盖——
 * 条目被读出来合并进 digest 之后，那份 scope 就是它唯一的出身证明；桶是额外多的落点。
 */
export function createMemoryRouter(
  state: RollingSummaryState,
  scopeOf: (sourceMessageId: string) => MemoryScope | undefined,
): (sourceMessageId: string) => RoutedMemory {
  return (sourceMessageId) => {
    const found = scopeOf(sourceMessageId);
    // 两侧都空的标签等于没打标签：既不建桶也不盖章，照旧进全局桶
    const scope = isEmptyScope(found) ? undefined : found;
    return {
      get bucket() { return scope ? bucketFor(state, scope) : state; },
      stamp: (item, key = 'scope') => (scope ? { ...item, [key]: scope } : item),
    };
  };
}

/**
 * 指代索引 upsert（LRU）：命中先删原位再 push 到尾部，让「最近被提到的」恒在尾部；裁剪
 * 从头部裁，裁掉的就是最久没被提及的指代。去重只在桶内做——主题 A 的「第二点」和主题 B 的
 * 「第二点」是两个对象，共用一张表时后者会把前者原地盖掉，而用户察觉不到自己拿错了。
 */
export function upsertReferent(referents: SummaryReferent[], incoming: SummaryReferent): void {
  const index = referents.findIndex(x => x.expression === incoming.expression);
  if (index >= 0) referents.splice(index, 1);
  referents.push(incoming);
}

/**
 * 更新/关闭线程时能看见的线程表：命中的桶 + 全局桶。
 *
 * 为什么关闭这一路不能只认桶：**存量线程全在全局桶里**，而 resolveThreadSourceIds 关的按
 * 定义就是老问题。只认桶的话，本轮范围一解析成功，那些老线程就再也匹配不上、永远关不掉，
 * 只增不减地占着摘要——这是确定会发生的倒退。全局桶本就是每个范围都必注入的那一半记忆，
 * 在「桶 + 全局桶」里匹配才是「本轮看得见的线程」的完整集合。跨 scope 桶仍然互不可见：
 * 主题 A 和主题 B 的同名线程各在各的桶里，谁也盖不掉谁——那正是分桶要挡住的事。
 */
function visibleThreads(state: RollingSummaryState, bucket: MemoryBucket): SummaryOpenThread[] {
  return bucket === state ? state.openThreads : [...bucket.openThreads, ...state.openThreads];
}

/**
 * 未决线程 upsert：(sourceMessageId, text) 复合键优先，miss 再按 text 兜底，都 miss 才新增
 * （新增一律落进命中的桶）。为什么不能只按 sourceMessageId：一条用户消息里问两件事是常态，
 * 单键会让第二个未决问题原地覆盖第一个；也不能只按 text：模型换个说法复述就多一条。
 */
export function upsertOpenThread(
  state: RollingSummaryState, bucket: MemoryBucket, incoming: SummaryOpenThread,
): void {
  const visible = visibleThreads(state, bucket);
  const existing = visible.find(
    x => x.sourceMessageId === incoming.sourceMessageId && x.text === incoming.text,
  ) ?? visible.find(x => x.text === incoming.text);
  if (!existing) {
    bucket.openThreads.push(incoming);
    return;
  }
  existing.status = incoming.status;
  existing.sourceMessageId = incoming.sourceMessageId; // text 兜底命中时以最新一次的来源为准
  // 命中既有线程时不动它的 scope：那是它当初被记下时的归属，不该被后来这一轮改写
}

/**
 * 某个来源消息的线程是否出现在**任何**桶里。用途是 refValidator 的豁免判定——问的是「这个
 * id 是不是我们自己写进摘要的真 id」，与它属于哪个桶无关，不能只看命中的那个桶。
 */
export function hasThreadSource(state: RollingSummaryState, sourceMessageId: string): boolean {
  return allBuckets(state).some(
    bucket => bucket.openThreads.some(thread => thread.sourceMessageId === sourceMessageId),
  );
}

/** 关闭线程：只动本轮看得见的那些（命中的桶 + 全局桶），别的主题里同源的线程不受影响 */
export function resolveThreads(
  state: RollingSummaryState, bucket: MemoryBucket, sourceMessageId: string,
): void {
  for (const thread of visibleThreads(state, bucket)) {
    if (thread.sourceMessageId === sourceMessageId) thread.status = 'resolved';
  }
}

/**
 * 复制各桶（数组逐个浅拷贝，元素随后会被就地改写），顺带丢掉空桶——写入侧先定桶再判重，
 * 一条重复记忆会留下一个空桶。全空时返回 undefined：没分桶的 state 该跟改造前一模一样。
 */
export function cloneScopedMemories(
  buckets: ScopedSessionMemory[] | undefined,
): ScopedSessionMemory[] | undefined {
  const kept = (buckets ?? [])
    .filter(bucket => bucket.activeGoal !== undefined || countEntries(bucket) > 0)
    .map(bucket => ({
      ...bucket,
      userProvidedContext: [...bucket.userProvidedContext],
      decisions: [...bucket.decisions],
      referents: [...bucket.referents],
      priorAnswers: [...bucket.priorAnswers],
      openThreads: [...bucket.openThreads],
    }));
  return kept.length > 0 ? kept : undefined;
}

/** 从桶里删掉最旧的一条，返回省下的 token 下界；只剩一条时返回 null（绝不把桶裁空） */
function dropOldestEntry(bucket: MemoryBucket): number | null {
  if (countEntries(bucket) <= 1) return null;
  // 两轮：先裁信不过的，validated 旧回答留到第二轮才动（与 dropOldestTrimmable 的保护一致）
  for (const trustedToo of [false, true]) {
    for (const field of BUCKET_TRIM_ORDER) {
      const items: unknown[] = bucket[field];
      const index = field === 'priorAnswers' && !trustedToo
        ? bucket.priorAnswers.findIndex(answer => !isValidatedPriorAnswer(answer))
        : (items.length > 0 ? 0 : -1);
      if (index < 0) continue;
      const [oldest] = items.splice(index, 1);
      return Math.max(0, estimateTokens(JSON.stringify(oldest)) - 1);
    }
  }
  return null;
}

/**
 * 分桶保底裁剪：先把超出保底额度的桶各自裁到保底，再看总量。没有这一步，一个聊得很长的
 * 主题会顺着「越旧越先裁」的老规则把别的主题整个挤掉——那个主题下次被问起时就是集体失忆。
 * 总量仍超预算时继续从**体量最大的桶**裁最旧的一条，但任何一个桶都至少留一条。
 *
 * token 记账与 dropOldestTrimmable 同口径：每删一条按「自身序列化估值 - 1」记为下界，
 * 恒不高估省下的量，故不会少裁；全程不做全量重估（长 state 下那是 O(n²) 次序列化）。
 */
export function trimScopedMemories(
  state: RollingSummaryState,
  tokens: number,
  budget: number,
): { tokens: number; dropped: number } {
  const buckets = state.scopedMemories ?? [];
  if (buckets.length === 0) return { tokens, dropped: 0 };

  const sizes = new Map<ScopedSessionMemory, number>(
    buckets.map(bucket => [bucket, estimateTokens(JSON.stringify(bucket))]),
  );
  const floor = Math.max(SCOPED_BUCKET_MIN_TOKENS, Math.floor(budget / buckets.length));
  let total = tokens;
  let dropped = 0;
  const cut = (bucket: ScopedSessionMemory): boolean => {
    const saved = dropOldestEntry(bucket);
    if (saved === null) return false;
    sizes.set(bucket, sizes.get(bucket)! - saved);
    total -= saved;
    dropped += 1;
    return true;
  };

  for (const bucket of buckets) {
    while (sizes.get(bucket)! > floor && cut(bucket)) { /* 裁到保底为止 */ }
  }
  while (total > budget) {
    const fattestFirst = [...buckets].sort((a, b) => sizes.get(b)! - sizes.get(a)!);
    if (!fattestFirst.some(cut)) break; // 每个桶都只剩一条了：到此为止，绝不整桶清空
  }
  return { tokens: total, dropped };
}
