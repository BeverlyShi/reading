/**
 * research/tools/deliveryContext.ts — 检索交付层增强（BEV-368 方案 D，BEV-380 同轮去重，
 * C1 结构组扩展，C2 跨命中去重 + 全局预算）
 *
 * 背景：search_books 的 tool_result 里每个候选只有 chunk 级 snippet。短文章类问题
 * （如「把分散原因串成完整论证链」）材料粒度不足，长书候选缺少上下文。本模块只在
 * **交付层**（tool_result 的模型可见文本）追加内容，嵌入/检索粒度完全不动：
 *
 * - 短书（content_raw.raw_text 剥 HTML 后 < SHORT_BOOK_CHAR_THRESHOLD）：附该书全文，
 *   **整轮**（一次 executeSearchTurn 内所有 search_books 调用共享同一个 TurnDeliveryState）
 *   每本书至多附一次全文——同轮第二次及以后命中同一短书的调用改渲染短桩，指向已经携带
 *   全文的候选别名（BEV-380：真实 trace 里同一短书在同轮两个调用各自附一次全文，模型
 *   可见文本里出现重复拷贝）。全文从 content_raw 取而非 chunk 拼接——即使存量 chunk
 *   尚未重建（BEV-368 分句吞小数事故），模型看到的也是完好原文。B1-c 起这条分支也纳入
 *   预算门：按剩余额度截断，额度不足最小阈值时不附全文、也不登记别名（避免后续短桩指向
 *   一份根本没交付过的全文）。表头长度一并计入预算；额度装不下整本时改用「正文节选」
 *   表头并且**不登记全量别名**——「宣称全量」与「实际交付」必须是同一件事。
 * - 长书（含 content_raw 缺失/为空的书——EPUB 目前不落 content_raw，见 bookService.ts
 *   头注释，故保守按长书处理，不静默放弃增强）：每个候选附邻接 chunk。
 *   - C1 结构感知切块：命中 chunk 带 struct_group_id（列表/表格/引用/代码块被切成多块
 *     的"家族章"）时，取同 chapter_chunk_id + 同 struct_group_id 的全部兄弟块（排除自身，
 *     按 seq 升序）而不是机械的前后各一段——组扩展的目的是把被切碎的结构整体拼回去，
 *     截断上限用更宽松的 STRUCT_GROUP_CONTEXT_MAX_CHARS。
 *   - 无 struct_group_id（旧数据 / 未被结构切分）：维持老行为，取前一个/后一个
 *     paragraph_chunk，截断在 ADJACENT_CONTEXT_MAX_CHARS。
 *   - **C2 跨命中去重**：`TurnDeliveryState.deliveredChunkIds` 记录本次调用内已经交付过
 *     文本的 chunk id（含每个候选自身的命中 chunk——它已经通过候选 snippet 展示过一次，
 *     若后面某个候选把它当邻接/结构组兄弟块取出会是重复内容）。邻接/组查询结果按此过滤，
 *     命中过的直接跳过，不重复拼进上下文——同一本书相邻两个命中共享的中间块只出现一次。
 *     候选自身的登记在遍历**之前**一次性完成，去重结果因而与候选顺序无关。
 *   - **已晋升的结构邻接候选**（book.origin='structural_neighbor'，见 tools/searchBooks.ts）
 *     不再走本模块的邻接查询：它的正文已经是拥有独立 alias 的正式候选，这里既不重复输出它
 *     自己，也不为它再扩一层「邻居的邻居」。未晋升的邻居仍走这条 non-citable 兜底。
 *   - **C2 全局预算**：`TOTAL_DELIVERY_BUDGET_CHARS` 是单次 buildBookDeliveryContext 调用
 *     产出总量的上限，按 `results`（检索排名）顺序累计。B1-c 起是**加时判**：剩余额度不足
 *     最小阈值就跳过该候选，够则把本区块按剩余额度截断后再追加——旧的「加之前判」允许最后
 *     一块整块超出预算，实际产出可远超账面。短书全文分支同样受此门限（见上）。单候选截断
 *     上限（ADJACENT_CONTEXT_MAX_CHARS / STRUCT_GROUP_CONTEXT_MAX_CHARS）依旧保留，作为
 *     预算之外的单项闸门。
 *
 * 去重决策在执行时（toolExecutor.ts 调用本模块时）做出并固化进落库的 SearchToolResult.
 * contextText——渲染函数（loopMessages.ts renderSearchToolResult）保持纯函数，只原样输出
 * 已经算好的 contextText，不重新查状态去重（研究环 transcript 重放必须逐字节稳定）。
 *
 * 边界：这里产出的文本只挂在 SearchToolResult.contextText 上，不touch候选 snippet、
 * 登记簿 SearchCandidateRecord、Evidence 晋升链——引用锚点仍是 candidates 里的 chunk 级
 * snippet，内部 chunkId/CFI 不经这条路径泄漏给模型（只用书名+正文/邻接文本）。
 */

import { getDb } from '../../../db';
import { isTauri } from '../../../env';
import { getContentRawText } from '../../../contentRawService';
import { stripHtml } from '../../../lightweightAiService';
import { parseRef, type NormalizedSearchResult } from '../../protocol';
import { sliceByCodePoints } from '../../tokens';
import { adjacentSeqs, assembleAdjacentContextBlock } from '../../../retrieval/neighbors';

/** content_raw 剥 HTML 后短于此视为「短书」，附全文 */
export const SHORT_BOOK_CHAR_THRESHOLD = 6000;

/** 短书全文区块的截断上限（与短书阈值一致：定义即是「短」，不需要再截更短） */
export const FULL_TEXT_BLOCK_MAX_CHARS = 6000;

/** 短书区块表头：全量交付 / 受预算所限只给了节选。两者互斥，表头长度一律计入预算 */
const fullTextHeader = (title: string) => `【以下为《${title}》全文，供组织答案时理解上下文】\n`;
const excerptHeader = (title: string) => `【以下为《${title}》正文节选（受上下文预算所限未能全量返回）】\n`;

/** 长书单候选邻接上下文的截断上限（无 struct_group_id 时的老行为） */
export const ADJACENT_CONTEXT_MAX_CHARS = 2000;

/** C1：结构组扩展上下文的截断上限——组扩展的目的是完整性，2000 装不下一个被切成两块的
 *  清单；但仍要封顶，C2 的跨候选预算问题不在本期放大太多 */
export const STRUCT_GROUP_CONTEXT_MAX_CHARS = 4000;

/**
 * C2 / B1-c：单次 buildBookDeliveryContext 调用产出总量的上限——按检索排名顺序累计，
 * **加时判**（按剩余额度截断当前区块），不是「加之前判」（最后一块可整块超出）。
 * 短书全文分支同样受此门限约束。
 *
 * 必须 < TRANSCRIPT_CALL_MAX_CHARS（research/limits.ts）：contextText 先在这里成型，
 * 再和 snippet 一起过单调用预算；这里放得比那儿宽，交付上下文一进 tool_result 就会被
 * 二次截断，两道预算互相打架。
 *
 * 调用方（toolExecutor 阶段 2.5）可以用 budgetChars 传入更紧的额度——单调用预算里
 * snippet 与 coverageContext 已经吃掉的部分在那里扣完再传进来，这里取两者的较小值。
 */
export const TOTAL_DELIVERY_BUDGET_CHARS = 3500;

/** 剩余额度低于此值就不再起新区块——几十个字的残段对模型没有用，只是噪声 */
const MIN_DELIVERY_BLOCK_CHARS = 200;

interface BookMeta {
  isShort: boolean;
  plainText: string;
}

/**
 * 整轮共享的去重状态（BEV-380 短书全文 + C2 长书邻接/结构组）：跨 executeSearchTurn 内多个
 * search_books 调用传递同一个实例。
 * - bookMetaCache 避免重复调用同一本书只查一次 content_raw；
 * - deliveredAliasesByBook 记录每本短书本轮已经通过哪些候选别名交付过全文——后到的调用据此
 *   判定「该不该再附一次全文」，并把已知别名塞进短桩提示里，让模型知道去哪找；
 * - deliveredChunkIds（C2）记录本次调用内已经交付过文本的 paragraph_chunk id（含每个候选
 *   自身的命中 chunk），邻接/结构组查询据此过滤，避免相邻两个候选共享的中间块被重复拼入。
 */
export interface TurnDeliveryState {
  bookMetaCache: Map<string, BookMeta>;
  deliveredAliasesByBook: Map<string, string[]>;
  deliveredChunkIds: Set<string>;
}

/** 每次 executeSearchTurn 开始时调用一次，产出全新的整轮去重状态 */
export function createTurnDeliveryState(): TurnDeliveryState {
  return { bookMetaCache: new Map(), deliveredAliasesByBook: new Map(), deliveredChunkIds: new Set() };
}

/** bookId → { isShort, plainText }，同一轮内重复命中同一本书只查一次 content_raw */
async function loadBookMeta(bookId: string, cache: Map<string, BookMeta>): Promise<BookMeta> {
  const cached = cache.get(bookId);
  if (cached) return cached;
  const rawText = await getContentRawText(bookId);
  const plainText = rawText ? stripHtml(rawText) : '';
  const meta: BookMeta = {
    isShort: plainText.length > 0 && plainText.length < SHORT_BOOK_CHAR_THRESHOLD,
    plainText,
  };
  cache.set(bookId, meta);
  return meta;
}

interface AdjacentRow {
  id: string;
  text: string;
}

interface AdjacentRowsResult {
  rows: AdjacentRow[];
  /** 该分支适用的单候选截断上限（结构组 4000 / 老邻接 2000），供调用方拼接后截断 */
  maxChars: number;
}

/**
 * 取 chunkId 所属 chapter_chunk 内的上下文候选行（未去重/未截断，交由调用方按
 * C2 的 deliveredChunkIds 过滤 + 预算裁定后再拼接）：
 * - 有 struct_group_id（C1）：同 chapter_chunk_id + 同 struct_group_id 的全部兄弟块
 *   （排除自身，按 seq 升序），单候选截断上限 STRUCT_GROUP_CONTEXT_MAX_CHARS；
 * - 无（老行为）：前一个/后一个 paragraph_chunk，单候选截断上限 ADJACENT_CONTEXT_MAX_CHARS。
 *
 * 返回行带 id（C2 去重要用），比核心 neighbors.ts 的纯文本形态多一层；「取哪些 seq」
 * 仍复用核心 adjacentSeqs，不在这里重写口径。
 */
async function loadAdjacentRows(chunkId: string): Promise<AdjacentRowsResult> {
  if (!isTauri()) return { rows: [], maxChars: ADJACENT_CONTEXT_MAX_CHARS };
  const db = await getDb();
  const selfRows = await db.select<{ chapter_chunk_id: string; seq: number; struct_group_id: string | null }[]>(
    'SELECT chapter_chunk_id, seq, struct_group_id FROM paragraph_chunks WHERE id = ?',
    [chunkId],
  );
  if (selfRows.length === 0) return { rows: [], maxChars: ADJACENT_CONTEXT_MAX_CHARS };
  const { chapter_chunk_id: chapterChunkId, seq, struct_group_id: structGroupId } = selfRows[0];

  if (structGroupId) {
    const siblingRows = await db.select<AdjacentRow[]>(
      'SELECT id, text FROM paragraph_chunks WHERE chapter_chunk_id = ? AND struct_group_id = ? AND id != ? ORDER BY seq ASC',
      [chapterChunkId, structGroupId, chunkId],
    );
    return { rows: siblingRows, maxChars: STRUCT_GROUP_CONTEXT_MAX_CHARS };
  }

  const [prevSeq, nextSeq] = adjacentSeqs(seq);
  const neighborRows = await db.select<(AdjacentRow & { seq: number })[]>(
    'SELECT id, text, seq FROM paragraph_chunks WHERE chapter_chunk_id = ? AND seq IN (?, ?) ORDER BY seq ASC',
    [chapterChunkId, prevSeq, nextSeq],
  );
  return { rows: neighborRows, maxChars: ADJACENT_CONTEXT_MAX_CHARS };
}

/**
 * 一次 search_books 调用的全部命中 → 交付层上下文文本。无命中或全部无法定位书籍时返回
 * undefined（不产出空区块）。
 *
 * @param results 本次调用的命中结果
 * @param resultAliases resultRef → 模型可见别名，取自本次调用刚登记/复用出的候选记录
 *   （toolExecutor.ts 在候选登记完成之后才调用本函数，故别名总是齐的）。用于短桩提示
 *   引用「内容已经在哪个别名里」，不参与去重判定本身。
 * @param turnState 整轮共享去重状态（BEV-380 短书 + C2 长书邻接/结构组），缺省时退化为
 *   单次调用内去重（旧行为，供不关心跨调用场景的调用点/测试直接用）。C2 的产出总量预算
 *   （TOTAL_DELIVERY_BUDGET_CHARS）与 turnState 无关，每次调用独立重新计数。
 * @param budgetChars 本次调用可用的产出额度上限，与 TOTAL_DELIVERY_BUDGET_CHARS 取较小值。
 *   调用方据此把单调用预算（snippet + coverageContext 之外的剩余额度）前移到装配时点，
 *   避免上下文在这里成型之后再被 tool_result 层整体删掉。
 */
export async function buildBookDeliveryContext(
  results: NormalizedSearchResult[],
  resultAliases: Map<string, string> = new Map(),
  turnState: TurnDeliveryState = createTurnDeliveryState(),
  budgetChars: number = TOTAL_DELIVERY_BUDGET_CHARS,
): Promise<string | undefined> {
  const bookResults = results.filter((r) => r.source === 'book' && r.book);
  if (bookResults.length === 0) return undefined;

  // 本次调用内已附过全文/已渲染过短桩的 bookId——同一调用内多候选命中同一本书，
  // 行为与旧版一致：只附一次，且不为“自己刚附过”再补一句短桩。
  const attachedThisCallBookIds = new Set<string>();
  const stubbedThisCallBookIds = new Set<string>();
  const sections: string[] = [];
  // C2 + B1-c：单次调用的产出总量预算，按 results（检索排名）顺序累计；短书全文与
  // 邻接/结构组区块一并受门控，加时按剩余额度截断。
  const budget = Math.min(TOTAL_DELIVERY_BUDGET_CHARS, budgetChars);
  let budgetUsed = 0;

  // RAG 可引用邻接扩展：本次调用的**全部**候选（含晋升成独立 alias 的结构邻接块）在遍历
  // 之前一次性登记为「已交付」。它们的正文已经通过候选 snippet 露过面，再作为 non-citable
  // 邻接正文输出就是重复占预算。预置而不是边遍历边 add：后者让去重结果依赖候选顺序——
  // 排在前面的候选会把排在后面的候选自身正文当成"新邻接块"取出来。
  for (const result of bookResults) turnState.deliveredChunkIds.add(result.book!.chunkId);

  for (const result of bookResults) {
    // 预算门提前到任何重活之前：loadBookMeta 是「取全书 content_raw + 正则剥 HTML」，
    // 额度耗尽时它的结果无论如何都用不上。budgetUsed 单调递增——这一条不够起一段有意义
    // 的区块，后面的候选同样不够，直接 break。代价是耗尽之后不再补短桩、不再登记
    // deliveredChunkIds（后续调用最多重复交付一次已经在 snippet 里露过的块，属冗余不属
    // 错误），换掉的是每个候选一次全书 IO。
    if (budget - budgetUsed < MIN_DELIVERY_BLOCK_CHARS) break;

    const book = result.book!;
    const parsed = parseRef(book.bookRef);
    const bookId = parsed?.kind === 'book' ? parsed.id : undefined;
    if (!bookId) continue;

    const meta = await loadBookMeta(bookId, turnState.bookMetaCache);

    if (meta.isShort) {
      const alias = resultAliases.get(result.resultRef);
      const deliveredAliases = turnState.deliveredAliasesByBook.get(bookId);

      if (deliveredAliases) {
        // 本轮内该书全文已经交付过：把本候选的别名并入已知列表（供后续调用的短桩引用），
        // 若这次全文正是本调用自己刚附上的（attachedThisCallBookIds 命中），沿用旧行为
        // 静默跳过，不再补一句短桩；只有「本轮更早的调用已经附过」才需要提示短桩。
        if (alias && !deliveredAliases.includes(alias)) deliveredAliases.push(alias);
        if (attachedThisCallBookIds.has(bookId)) continue;
        if (stubbedThisCallBookIds.has(bookId)) continue;
        stubbedThisCallBookIds.add(bookId);
        const aliasSegment = deliveredAliases.length > 0 ? ` ${deliveredAliases.join('/')}` : '';
        const stub = `【《${book.bookTitle}》内容已于本轮${aliasSegment}全量返回，本次调用无新增内容】`;
        sections.push(stub);
        budgetUsed += stub.length;
        continue;
      }

      // B1-c：短书全文纳入预算门。额度不够起一段有意义的全文时**既不附全文、也不登记
      // deliveredAliasesByBook**——登记了却没附，后面的调用会渲染出指向「其实没交付过
      // 全文」的别名的短桩，比不提这本书更糟。
      const remaining = budget - budgetUsed;
      if (remaining < MIN_DELIVERY_BLOCK_CHARS) continue;

      // 表头长度计入预算，先按「全量表头」试算正文额度；只有正文一字不落地装进来才算
      // 全量交付。登记 deliveredAliasesByBook（= 对后续调用宣称"已全量返回"）推迟到这
      // 一刻——截断的节选不登记，绝不让后来的短桩指向一份被截过的全文。
      const header = fullTextHeader(book.bookTitle);
      const fullBody = sliceByCodePoints(
        meta.plainText,
        Math.min(FULL_TEXT_BLOCK_MAX_CHARS, remaining - header.length),
      );
      if (fullBody === meta.plainText) {
        attachedThisCallBookIds.add(bookId);
        turnState.deliveredAliasesByBook.set(bookId, alias ? [alias] : []);
        const fullSection = header + fullBody;
        sections.push(fullSection);
        budgetUsed += fullSection.length;
        continue;
      }

      // 装不下全量：换节选表头（表头本身更长，正文额度要按它重算），不登记全量别名。
      const partialHeader = excerptHeader(book.bookTitle);
      const partialBody = sliceByCodePoints(
        meta.plainText,
        Math.min(FULL_TEXT_BLOCK_MAX_CHARS, remaining - partialHeader.length),
      );
      if (partialBody.length < MIN_DELIVERY_BLOCK_CHARS) continue;
      const partialSection = partialHeader + partialBody;
      sections.push(partialSection);
      budgetUsed += partialSection.length;
      continue;
    }

    // 长书（或 content_raw 缺失）：按候选附邻接/结构组上下文（C1）。命中块自身"已交付"
    // 的登记（C2）已在循环前统一完成，见上方预置。

    // 结构邻接候选不再做二次扩展：它自己就是某个锚点的邻居，再往外扩只会把「邻居的邻居」
    // 拉进来稀释预算，而它的正文已经作为正式候选 snippet 交付过。
    if (book.origin === 'structural_neighbor') continue;

    // C2 + B1-c 全局预算：剩余额度不够起一段有意义的区块就跳过（跳过在查库之前，省一次
    // DB 往返，也不把这些 chunk 标记成「已交付」）；够就查回来、按剩余额度截断后再追加。
    const remaining = budget - budgetUsed;
    if (remaining < MIN_DELIVERY_BLOCK_CHARS) continue;

    const { rows, maxChars } = await loadAdjacentRows(book.chunkId);
    if (rows.length === 0) continue;

    // C2 跨命中去重：过滤掉本轮已经交付过的 chunk（含被其他候选取过的邻接/结构组兄弟块，
    // 或恰好是别的候选自身命中块），全部被过滤掉时该候选不产出区块。
    const freshRows = rows.filter((r) => !turnState.deliveredChunkIds.has(r.id));
    if (freshRows.length === 0) continue;
    freshRows.forEach((r) => turnState.deliveredChunkIds.add(r.id));

    // 装配复用核心 assembleAdjacentContextBlock（join/截断/【邻接上下文 · 书名 · 章节】
    // 表头都在那儿单点定义），这里只负责喂进去重后的行与本分支的 maxChars。
    const adjacentSection = assembleAdjacentContextBlock({
      bookTitle: book.bookTitle,
      chapterTitle: book.chapterTitle,
      neighborTexts: freshRows.map((r) => r.text),
      maxChars,
    });
    if (!adjacentSection) continue;
    // 加时判：单候选上限（maxChars）之外再按本次调用的剩余额度截一刀。走码点截断——
    // 裸 slice 落点正好在代理对中间会留下孤立高位代理（详见 tokens.sliceByCodePoints）。
    // 额度按码点计（与 *_MAX_CHARS 的既有口径一致），星形平面字符密集的文本实际
    // UTF-16 长度最多到额度的两倍；budgetUsed 按真实产出记账，不会连锁放大。
    const trimmed = sliceByCodePoints(adjacentSection, remaining);
    sections.push(trimmed);
    budgetUsed += trimmed.length;
  }

  return sections.length > 0 ? sections.join('\n\n') : undefined;
}
