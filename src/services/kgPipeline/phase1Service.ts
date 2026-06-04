import { getDb } from '../db';
import { getApiKey } from '../translationService';
import { appFetch } from '../httpClient';
import { isTauri } from '../env';
import { isBeforeFirstContent } from '../../utils/epubContentUtils';
import { normalizeHref } from '../../utils/hrefUtils';
import type { TocItem } from '../../types/book';
import type { BookKgNodeType, BookKgEdgeType } from '../../types/bookKnowledgeGraph';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
const TIMEOUT_MS = 60_000;
const BATCH_SIZE = 1;

const VALID_NODE_TYPES: BookKgNodeType[] = ['entity', 'concept', 'event', 'claim'];
const VALID_EDGE_TYPES: BookKgEdgeType[] = ['属于', '支撑', '论述', '导致', '对立'];

// ── 内部类型 ──────────────────────────────────────────────────────────────────

interface Segment {
  segment_id: string;
  chapter_href: string;
  chapter_title: string;
  text_content: string;
  char_base_offset: number;
}

interface AiNode {
  name: string;
  type: BookKgNodeType;
  description: string;
  cross_para_potential: 'high' | 'low';
  confidence: number;
}

interface AiRelation {
  source: string;
  target: string;
  type: BookKgEdgeType;
  confidence: number;
  char_offset_start: number;
  char_offset_end: number;
  text_excerpt: string;
}

interface AiSegmentOutput {
  nodes: AiNode[];
  relations: AiRelation[];
  paragraph_main_claim: string | null;
}

// ── System Prompt ─────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `你是一个专业的知识图谱抽取引擎。你的任务是从给定的书籍段落中，识别出重要节点和节点间的关系，并以严格的 JSON 格式输出。不做总结，不做解释，只做结构化抽取。

## 节点类型定义

从段落中识别以下四类节点，不同类型对 name 和 description 的要求不同：

**元素（entity）**：具体的人、地点、组织、作品
- name：短名称（如"Fred Brooks"、"贝尔实验室"）
- description：一句话身份说明（如"《人月神话》的作者，IBM System/360 项目经理"）

**概念（concept）**：抽象的定义、术语、原理
- name：短术语（如"Brooks 定律"、"关键路径"）
- description：一句话定义（如"向进度落后的软件项目增加人手，只会使进度更落后"）

**事件（event）**：发生的事、变化过程、运作机制
- name：事件名（如"IBM System/360 开发"）
- description：完整的起因、经过、结果描述

**观点（claim）**：作者的判断、主张、结论
- name：完整陈述句，必须是作者明确表达的主张（如"向进度落后的软件项目增加人手会使进度更落后"）
- description：补充阐述或论证背景

## 关系类型定义

识别节点之间的以下五类关系：

- **属于**：从属或分类关系（source 是 target 的子集或成员）
- **支撑**：论证或举例关系（source 为 target 提供证据或例子）
- **论述**：观点对概念/事件/元素的阐释或判断（source 必须是 claim 节点，target 是它所阐释的对象）
- **导致**：因果关系，含时间演化（source 导致或演化为 target）
- **对立**：矛盾或对比关系（source 与 target 相互冲突或对比）

## 节点准入规则

以下情况不创建节点：
- 术语仅在文中被使用，而未被定义或展开讨论
- 实体仅被提及，而未被论述其与核心主题的关系
- 概念可被更高级概念自然包含（判断标准：删除该节点后，读者对文章的理解是否有损失）

以下内容**禁止**提取为节点：
- URL、超链接、邮箱地址
- 哈希值、区块链钱包地址、十六进制字符串
- 单个变量赋值或数值算例（如 b = 0.5、f* ≈ 0.175）
- 文件路径、命令行片段、代码函数名
- 仅出现在段落内的章节序号、页码、脚注标记

event 类型仅用于**有明确时间锚点的真实事件**（某产品发布、某事件发生、某阶段完成）。操作步骤、配置说明、数学推导过程不属于 event，应归为 concept 或不提取。

若同一概念在段落内同时出现多语言表达（如中英文），只保留书籍主语言版本，不要为同一概念创建两个节点。

## 跨段落潜力标记

cross_para_potential 字段标记为 "high" 的条件（满足其一即可）：
- 作者反复强调的核心概念或主张
- 作者明确批判或对比的概念（对立关系节点）
- 段落内未被完整解释、留待后续展开的节点
- 段落内已与多个节点建立关系的高连接度节点

不满足以上条件的节点标记为 "low"。

## 段落主观点归属

paragraph_main_claim 字段填写本段落最核心论述或支撑的节点名称（从已抽取的 nodes 中选一个）。如果段落没有明确主观点，填 null。

## 输出格式

严格输出以下 JSON，不添加任何解释文字：

{
  "nodes": [
    {
      "name": "节点名称",
      "type": "entity | concept | event | claim",
      "description": "描述",
      "cross_para_potential": "high | low",
      "confidence": 0到1之间的小数
    }
  ],
  "relations": [
    {
      "source": "源节点名称（必须出现在 nodes 中）",
      "target": "目标节点名称（必须出现在 nodes 中）",
      "type": "属于 | 支撑 | 论述 | 导致 | 对立",
      "confidence": 0到1之间的小数,
      "char_offset_start": 关系证据在段落内的起始字符位置,
      "char_offset_end": 关系证据在段落内的结束字符位置,
      "text_excerpt": "20到50字的原文片段"
    }
  ],
  "paragraph_main_claim": "节点名称或 null"
}

约束：
- relations 中的 source 和 target 必须是本次 nodes 中已存在的名称，不能凭空引用
- char_offset_start 和 char_offset_end 是相对于本段落文本的偏移量，从 0 开始计数
- confidence 反映你对该节点或关系判断的把握程度，不确定时填 0.5`;

// ── 工具函数 ──────────────────────────────────────────────────────────────────

function extractJson(raw: string): string {
  const fenced = raw.match(/```json\s*([\s\S]*?)```/);
  if (fenced) return fenced[1].trim();

  const fenced2 = raw.match(/```\s*([\s\S]*?)```/);
  if (fenced2) return fenced2[1].trim();

  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) return raw.slice(start, end + 1);

  return raw.trim();
}

// ── 段落提取 ──────────────────────────────────────────────────────────────────

export async function extractSegmentsFromEpub(
  epubBook: unknown,
  book: { toc?: TocItem[] },
): Promise<Segment[]> {
  const spineItems: any[] = (epubBook as any)?.spine?.items ?? [];
  const segments: Segment[] = [];

  const titleMap = new Map<string, string>();
  for (const tocItem of (book.toc ?? [])) {
    titleMap.set(normalizeHref(tocItem.href), tocItem.label);
  }

  let chapterIndex = 0;

  for (const spineItem of spineItems) {
    const href: string = spineItem.href ?? spineItem.canonical ?? '';

    if (isBeforeFirstContent(href, book, epubBook)) continue;

    const item = (epubBook as any).spine.get(href || (spineItem.index ?? chapterIndex));
    if (!item || typeof item.load !== 'function') {
      chapterIndex++;
      continue;
    }

    try {
      await item.load((epubBook as any).load.bind(epubBook));
      const doc: Document | null = item.document ?? null;

      if (doc) {
        const chapterTitle =
          titleMap.get(normalizeHref(href)) ?? `Chapter ${chapterIndex + 1}`;
        const paragraphs = Array.from(doc.querySelectorAll('p'));
        let charOffset = 0;
        let paraIndex = 0;

        for (const p of paragraphs) {
          const text = (p.textContent ?? '').trim();
          if (text.length < 20) {
            charOffset += text.length + 1;
            continue;
          }

          segments.push({
            segment_id: `ch${String(chapterIndex).padStart(2, '0')}_para_${String(paraIndex).padStart(3, '0')}`,
            chapter_href: href,
            chapter_title: chapterTitle,
            text_content: text,
            char_base_offset: charOffset,
          });

          charOffset += text.length + 1;
          paraIndex++;
        }
      }
    } catch (err) {
      console.warn(`[phase1] Failed to load chapter ${href}:`, err);
    } finally {
      item.unload();
    }

    chapterIndex++;
  }

  return segments;
}

// ── AI 调用 ───────────────────────────────────────────────────────────────────

function buildPhase1Prompt(
  segment: Segment,
  bookTitle: string,
): { system: string; user: string } {
  return {
    system: SYSTEM_PROMPT,
    user: `书名：${bookTitle}\n章节：${segment.chapter_title}\n\n段落内容：\n${segment.text_content}`,
  };
}

async function callPhase1Ai(
  segment: Segment,
  bookTitle: string,
  apiKey: string,
): Promise<AiSegmentOutput> {
  const { system, user } = buildPhase1Prompt(segment, bookTitle);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: 2000,
        temperature: 0.2,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.warn(
        `[phase1] AI call failed for ${segment.segment_id}: ${res.status} ${errText.slice(0, 200)}`,
      );
      return { nodes: [], relations: [], paragraph_main_claim: null };
    }

    const json = await res.json();
    const raw: string = json.choices?.[0]?.message?.content ?? '';

    try {
      const parsed = JSON.parse(extractJson(raw)) as AiSegmentOutput;
      return {
        nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
        relations: Array.isArray(parsed.relations) ? parsed.relations : [],
        paragraph_main_claim: parsed.paragraph_main_claim ?? null,
      };
    } catch {
      console.warn(`[phase1] JSON parse failed for ${segment.segment_id}`);
      return { nodes: [], relations: [], paragraph_main_claim: null };
    }
  } catch (err) {
    console.warn(`[phase1] fetch error for ${segment.segment_id}:`, err);
    return { nodes: [], relations: [], paragraph_main_claim: null };
  } finally {
    clearTimeout(timer);
  }
}

// ── 数据持久化 ────────────────────────────────────────────────────────────────

async function persistSegmentResult(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  bookId: string,
  segment: Segment,
  result: AiSegmentOutput,
): Promise<void> {
  const now = Date.now();
  const nodeNameToId = new Map<string, string>();

  for (const node of result.nodes) {
    if (!node.name?.trim()) continue;

    const existing = (await db.select(
      'SELECT id FROM book_kg_nodes WHERE book_id = ? AND name = ? AND is_deleted = 0',
      [bookId, node.name],
    )) as { id: string }[];

    if (existing.length > 0) {
      nodeNameToId.set(node.name, existing[0].id);
      await db.execute(
        'UPDATE book_kg_nodes SET occurrence_count = occurrence_count + 1, updated_at = ? WHERE id = ?',
        [now, existing[0].id],
      );
    } else {
      const id = crypto.randomUUID();
      nodeNameToId.set(node.name, id);
      await db.execute(
        `INSERT INTO book_kg_nodes
          (id, book_id, name, type, description, chapter_ref, confidence,
           cross_para_potential, occurrence_count, argument_strength, is_deleted,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?, ?)`,
        [
          id,
          bookId,
          node.name,
          VALID_NODE_TYPES.includes(node.type) ? node.type : 'concept',
          node.description ?? null,
          segment.chapter_href,
          typeof node.confidence === 'number' ? node.confidence : 0.5,
          node.cross_para_potential === 'high' ? 'high' : 'low',
          now,
          now,
        ],
      );
    }
  }

  for (const rel of result.relations) {
    let sourceId = nodeNameToId.get(rel.source);
    if (!sourceId) {
      const rows = (await db.select(
        'SELECT id FROM book_kg_nodes WHERE book_id = ? AND name = ? AND is_deleted = 0',
        [bookId, rel.source],
      )) as { id: string }[];
      if (rows.length === 0) {
        console.warn(
          `[phase1] relation source not found: "${rel.source}" in ${segment.segment_id}`,
        );
        continue;
      }
      sourceId = rows[0].id;
    }

    let targetId = nodeNameToId.get(rel.target);
    if (!targetId) {
      const rows = (await db.select(
        'SELECT id FROM book_kg_nodes WHERE book_id = ? AND name = ? AND is_deleted = 0',
        [bookId, rel.target],
      )) as { id: string }[];
      if (rows.length === 0) {
        console.warn(
          `[phase1] relation target not found: "${rel.target}" in ${segment.segment_id}`,
        );
        continue;
      }
      targetId = rows[0].id;
    }

    const existingEdge = (await db.select(
      'SELECT id FROM book_kg_edges WHERE book_id = ? AND source_node_id = ? AND target_node_id = ? AND rel_type = ?',
      [bookId, sourceId, targetId, VALID_EDGE_TYPES.includes(rel.type) ? rel.type : '支撑'],
    )) as { id: string }[];
    if (existingEdge.length > 0) continue;

    const absStart =
      typeof rel.char_offset_start === 'number'
        ? segment.char_base_offset + rel.char_offset_start
        : null;
    const absEnd =
      typeof rel.char_offset_end === 'number'
        ? segment.char_base_offset + rel.char_offset_end
        : null;

    await db.execute(
      `INSERT INTO book_kg_edges
        (id, book_id, source_node_id, target_node_id, rel_type, confidence,
         segment_id, chapter_href, char_offset_start, char_offset_end,
         text_excerpt, cfi, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      [
        crypto.randomUUID(),
        bookId,
        sourceId,
        targetId,
        VALID_EDGE_TYPES.includes(rel.type) ? rel.type : '支撑',
        typeof rel.confidence === 'number' ? rel.confidence : 0.5,
        segment.segment_id,
        segment.chapter_href,
        absStart,
        absEnd,
        rel.text_excerpt ?? null,
        now,
      ],
    );
  }
}

// ── Meta 状态管理 ─────────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function initBookKgMeta(db: any, bookId: string, totalSegments: number): Promise<void> {
  const now = Date.now();
  await db.execute(
    `INSERT INTO book_kg_meta
      (book_id, status, phase1_done, phase2_done, total_segments, processed_segments,
       layout_type, root_node_id, layout_json, error_msg,
       started_at, completed_at, created_at, updated_at)
     VALUES (?, 'processing', 0, 0, ?, 0, NULL, NULL, NULL, NULL, ?, NULL, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET
       status = 'processing',
       phase1_done = 0,
       phase2_done = 0,
       total_segments = excluded.total_segments,
       processed_segments = 0,
       layout_json = NULL,
       started_at = excluded.started_at,
       error_msg = NULL,
       updated_at = excluded.updated_at`,
    [bookId, totalSegments, now, now, now],
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function updateProgress(db: any, bookId: string, processed: number): Promise<void> {
  await db.execute(
    'UPDATE book_kg_meta SET processed_segments = ?, updated_at = ? WHERE book_id = ?',
    [processed, Date.now(), bookId],
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function finalizePhase1(db: any, bookId: string): Promise<void> {
  await db.execute(
    'UPDATE book_kg_meta SET phase1_done = 1, updated_at = ? WHERE book_id = ?',
    [Date.now(), bookId],
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function setMetaError(db: any, bookId: string, msg: string): Promise<void> {
  await db.execute(
    "UPDATE book_kg_meta SET status = 'error', error_msg = ?, updated_at = ? WHERE book_id = ?",
    [msg.slice(0, 500), Date.now(), bookId],
  );
}

// ── 非 EPUB 段落提取（从 paragraph_chunks 表读取）────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function extractSegmentsFromDb(db: any, bookId: string): Promise<Segment[]> {
  const rows = (await db.select(
    `SELECT pc.id        AS segment_id,
            cc.chapter_href,
            COALESCE(cc.chapter_title, cc.chapter_href) AS chapter_title,
            pc.text      AS text_content,
            pc.seq
     FROM paragraph_chunks pc
     JOIN chapter_chunks    cc ON cc.id = pc.chapter_chunk_id
     WHERE pc.book_id = ?
       AND LENGTH(pc.text) >= 20
     ORDER BY cc.summary_order, pc.seq`,
    [bookId],
  )) as Array<{
    segment_id: string;
    chapter_href: string;
    chapter_title: string;
    text_content: string;
    seq: number;
  }>;

  // char_base_offset 按章节累计
  const segments: Segment[] = [];
  let prevChapter = '';
  let charOffset = 0;

  for (const row of rows) {
    if (row.chapter_href !== prevChapter) {
      charOffset = 0;
      prevChapter = row.chapter_href;
    }
    segments.push({
      segment_id: row.segment_id,
      chapter_href: row.chapter_href,
      chapter_title: row.chapter_title,
      text_content: row.text_content,
      char_base_offset: charOffset,
    });
    charOffset += row.text_content.length + 1;
  }

  return segments;
}

// ── 主入口 ────────────────────────────────────────────────────────────────────

export async function runPhase1(
  epubBook: unknown | null,
  book: { toc?: TocItem[]; format?: string },
  bookId: string,
  bookTitle: string,
): Promise<void> {
  if (!isTauri()) return;

  const apiKey = await getApiKey();
  if (!apiKey) {
    console.warn('[phase1] No API key configured, skipping KG generation');
    return;
  }

  const db = await getDb();

  // 幂等守卫：已完成则跳过，避免重启后重复跑 AI
  const metaRows = (await db.select(
    'SELECT phase1_done, phase2_done FROM book_kg_meta WHERE book_id = ?',
    [bookId],
  )) as Array<{ phase1_done: number; phase2_done: number }>;
  if (metaRows[0]?.phase1_done === 1 && metaRows[0]?.phase2_done === 1) {
    console.log('[phase1] KG already complete, skipping');
    return;
  }

  const isEpub = book.format === 'epub';
  const segments =
    isEpub && epubBook
      ? await extractSegmentsFromEpub(epubBook, book)
      : await extractSegmentsFromDb(db, bookId);

  if (segments.length === 0) {
    console.warn('[phase1] No segments extracted from book');
    return;
  }

  await initBookKgMeta(db, bookId, segments.length);

  let processed = 0;

  try {
    for (let i = 0; i < segments.length; i += BATCH_SIZE) {
      const batch = segments.slice(i, i + BATCH_SIZE);

      const results = await Promise.allSettled(
        batch.map((seg) => callPhase1Ai(seg, bookTitle, apiKey)),
      );

      for (let j = 0; j < batch.length; j++) {
        const result = results[j];
        if (result.status === 'fulfilled') {
          await persistSegmentResult(db, bookId, batch[j], result.value);
          if (result.value.nodes.length > 0 || result.value.relations.length > 0) {
            const seg = batch[j];
            console.groupCollapsed(
              `[phase1] ${seg.segment_id} | ${seg.chapter_title} | 节点 ${result.value.nodes.length} 条 关系 ${result.value.relations.length} 条`,
            );
            if (result.value.nodes.length > 0) {
              console.table(
                result.value.nodes.map((n) => ({
                  名称: n.name,
                  类型: n.type,
                  描述: n.description?.slice(0, 40) ?? '',
                  潜力: n.cross_para_potential,
                  置信度: n.confidence,
                })),
              );
            }
            if (result.value.relations.length > 0) {
              console.table(
                result.value.relations.map((r) => ({
                  源节点: r.source,
                  关系: r.type,
                  目标节点: r.target,
                  置信度: r.confidence,
                  文本片段: r.text_excerpt?.slice(0, 30) ?? '',
                })),
              );
            }
            console.groupEnd();
          }
        } else {
          console.warn(`[phase1] segment ${batch[j].segment_id} rejected:`, result.reason);
        }
      }

      processed += batch.length;
      await updateProgress(db, bookId, processed);
      await new Promise(r => setTimeout(r, 0)); // 每段处理完后让出主线程
    }

    await finalizePhase1(db, bookId);

    // ── Phase 2：全局处理 ─────────────────────────────────────────────────────
    const { runPhase2 } = await import('./phase2Service');
    await runPhase2(bookId, bookTitle);

    // ── 最终汇总 ──────────────────────────────────────────────────────────────
    const allNodes = (await db.select(
      `SELECT name, type, description, cross_para_potential, confidence, occurrence_count
       FROM book_kg_nodes WHERE book_id = ? AND is_deleted = 0
       ORDER BY occurrence_count DESC, confidence DESC`,
      [bookId],
    )) as Array<{
      name: string; type: string; description: string;
      cross_para_potential: string; confidence: number; occurrence_count: number;
    }>;

    const allEdges = (await db.select(
      `SELECT e.rel_type, n1.name AS source, n2.name AS target, e.confidence, e.text_excerpt
       FROM book_kg_edges e
       JOIN book_kg_nodes n1 ON n1.id = e.source_node_id
       JOIN book_kg_nodes n2 ON n2.id = e.target_node_id
       WHERE e.book_id = ?
       ORDER BY e.rel_type, e.confidence DESC`,
      [bookId],
    )) as Array<{
      rel_type: string; source: string; target: string;
      confidence: number; text_excerpt: string;
    }>;

    console.groupCollapsed(
      `[phase1] ✅ 完成 — ${processed} 段落 | 节点 ${allNodes.length} 个 | 关系 ${allEdges.length} 条`,
    );
    console.log('📌 节点汇总（按出现频次排序）:');
    console.table(
      allNodes.map((n) => ({
        名称: n.name,
        类型: n.type,
        描述: n.description?.slice(0, 50) ?? '',
        出现次数: n.occurrence_count,
        跨段落潜力: n.cross_para_potential,
        置信度: n.confidence,
      })),
    );
    console.log('🔗 关系汇总（按关系类型排序）:');
    console.table(
      allEdges.map((e) => ({
        关系: e.rel_type,
        源节点: e.source,
        目标节点: e.target,
        置信度: e.confidence,
        文本片段: e.text_excerpt?.slice(0, 40) ?? '',
      })),
    );
    console.groupEnd();
  } catch (err) {
    await setMetaError(db, bookId, String(err));
    throw err;
  }
}
