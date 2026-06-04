import { getDb } from '../db';
import { getApiKey } from '../translationService';
import { appFetch } from '../httpClient';
import { isTauri } from '../env';
import type { BookKgNodeType, BookKgEdgeType } from '../../types/bookKnowledgeGraph';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
const TIMEOUT_MS = 60_000;
const MERGE_BATCH_SIZE = 20;
const CROSS_PARA_BATCH_SIZE = 30;

const VALID_EDGE_TYPES: BookKgEdgeType[] = ['属于', '支撑', '论述', '导致', '对立'];

// ── 内部类型 ──────────────────────────────────────────────────────────────────

interface DbNode {
  id: string;
  name: string;
  type: BookKgNodeType;
  description: string | null;
  occurrence_count: number;
  confidence: number;
  cross_para_potential: 'high' | 'low';
}

interface DbEdge {
  id: string;
  source_node_id: string;
  target_node_id: string;
  rel_type: BookKgEdgeType;
}

interface MergeVerdict {
  pair_id: number;
  verdict: 'equivalent' | 'hierarchical' | 'related';
}

interface AiCrossParaRelation {
  source_id: string;
  target_id: string;
  type: BookKgEdgeType;
  confidence: number;
}

// ── 工具函数 ──────────────────────────────────────────────────────────────────

function extractJson(raw: string): string {
  const fenced = raw.match(/```json\s*([\s\S]*?)```/);
  if (fenced) return fenced[1].trim();
  const fenced2 = raw.match(/```\s*([\s\S]*?)```/);
  if (fenced2) return fenced2[1].trim();
  const arrStart = raw.indexOf('[');
  const arrEnd = raw.lastIndexOf(']');
  if (arrStart !== -1 && arrEnd !== -1 && arrEnd > arrStart) return raw.slice(arrStart, arrEnd + 1);
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) return raw.slice(start, end + 1);
  return raw.trim();
}

async function callDeepSeek(
  system: string,
  user: string,
  apiKey: string,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        max_tokens: 2000,
        temperature: 0.1,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn(`[phase2] DeepSeek error: ${res.status}`);
      return '';
    }
    const json = await res.json();
    return json.choices?.[0]?.message?.content ?? '';
  } catch (err) {
    console.warn('[phase2] fetch error:', err);
    return '';
  } finally {
    clearTimeout(timer);
  }
}

// ── 边去重检查 ─────────────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function edgeExists(db: any, bookId: string, srcId: string, tgtId: string, relType: BookKgEdgeType): Promise<boolean> {
  const rows = (await db.select(
    'SELECT id FROM book_kg_edges WHERE book_id = ? AND source_node_id = ? AND target_node_id = ? AND rel_type = ?',
    [bookId, srcId, tgtId, relType],
  )) as { id: string }[];
  return rows.length > 0;
}

// ── 步骤一：节点合并去重 ──────────────────────────────────────────────────────

function normalizeStr(s: string): string {
  return s.toLowerCase().replace(/[\s\p{P}]/gu, '');
}

function commonPrefixLength(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function isCandidatePair(a: string, b: string): boolean {
  if (!a || !b) return false;
  const na = normalizeStr(a);
  const nb = normalizeStr(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  return commonPrefixLength(na, nb) >= 4;
}

function generateCandidatePairs(nodes: DbNode[]): Array<{ pair_id: number; nodeA: DbNode; nodeB: DbNode }> {
  const pairs: Array<{ pair_id: number; nodeA: DbNode; nodeB: DbNode }> = [];
  let pairId = 0;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (isCandidatePair(nodes[i].name, nodes[j].name)) {
        pairs.push({ pair_id: pairId++, nodeA: nodes[i], nodeB: nodes[j] });
      }
    }
  }
  return pairs;
}

const MERGE_SYSTEM_PROMPT = `你是知识图谱节点去重引擎。对以下节点对逐一判断关系并输出 JSON 数组。

判断标准：
- equivalent：两个节点描述同一概念/实体，可以合并为一个
- hierarchical：一个节点是另一个节点的子类或下位概念
- related：相关但独立，不需要合并

保守策略：仅当你非常确定时才选 equivalent，宁可选 related。

输出格式（严格 JSON 数组，无额外文字）：
[{ "pair_id": <数字>, "verdict": "equivalent|hierarchical|related" }, ...]`;

async function callMergeAi(
  pairs: Array<{ pair_id: number; nodeA: DbNode; nodeB: DbNode }>,
  apiKey: string,
): Promise<MergeVerdict[]> {
  const results: MergeVerdict[] = [];

  for (let i = 0; i < pairs.length; i += MERGE_BATCH_SIZE) {
    const batch = pairs.slice(i, i + MERGE_BATCH_SIZE);
    const userContent = JSON.stringify(
      batch.map(p => ({
        pair_id: p.pair_id,
        node_a: { name: p.nodeA.name, type: p.nodeA.type, description: p.nodeA.description },
        node_b: { name: p.nodeB.name, type: p.nodeB.type, description: p.nodeB.description },
      })),
      null,
      2,
    );

    const raw = await callDeepSeek(MERGE_SYSTEM_PROMPT, userContent, apiKey);
    if (!raw) continue;

    try {
      const parsed = JSON.parse(extractJson(raw)) as MergeVerdict[];
      if (Array.isArray(parsed)) results.push(...parsed);
    } catch {
      console.warn('[phase2] merge AI parse failed for batch starting at', i);
    }
  }

  return results;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function executeMerge(
  db: any,
  bookId: string,
  verdicts: MergeVerdict[],
  pairMap: Map<number, { nodeA: DbNode; nodeB: DbNode }>,
): Promise<{ equivalentCount: number; hierarchicalCount: number }> {
  let equivalentCount = 0;
  let hierarchicalCount = 0;

  for (const verdict of verdicts) {
    const pair = pairMap.get(verdict.pair_id);
    if (!pair) continue;

    if (verdict.verdict === 'equivalent') {
      // 保留 occurrence_count 更高的节点为主节点
      const winner = pair.nodeA.occurrence_count >= pair.nodeB.occurrence_count ? pair.nodeA : pair.nodeB;
      const loser = winner === pair.nodeA ? pair.nodeB : pair.nodeA;

      // 检查 loser 是否已被删除（可能被之前的合并操作删除）
      const loserCheck = (await db.select(
        'SELECT id FROM book_kg_nodes WHERE id = ? AND is_deleted = 0',
        [loser.id],
      )) as { id: string }[];
      if (loserCheck.length === 0) continue;

      // 获取 loser 的所有边
      const loserEdges = (await db.select(
        'SELECT id, source_node_id, target_node_id, rel_type FROM book_kg_edges WHERE book_id = ? AND (source_node_id = ? OR target_node_id = ?)',
        [bookId, loser.id, loser.id],
      )) as DbEdge[];

      for (const edge of loserEdges) {
        const newSrc = edge.source_node_id === loser.id ? winner.id : edge.source_node_id;
        const newTgt = edge.target_node_id === loser.id ? winner.id : edge.target_node_id;

        // 自环边直接删除
        if (newSrc === newTgt) {
          await db.execute('DELETE FROM book_kg_edges WHERE id = ?', [edge.id]);
          continue;
        }

        const exists = await edgeExists(db, bookId, newSrc, newTgt, edge.rel_type);
        if (exists) {
          await db.execute('DELETE FROM book_kg_edges WHERE id = ?', [edge.id]);
        } else {
          await db.execute(
            'UPDATE book_kg_edges SET source_node_id = ?, target_node_id = ? WHERE id = ?',
            [newSrc, newTgt, edge.id],
          );
        }
      }

      await db.execute(
        'UPDATE book_kg_nodes SET is_deleted = 1, updated_at = ? WHERE id = ?',
        [Date.now(), loser.id],
      );
      equivalentCount++;

    } else if (verdict.verdict === 'hierarchical') {
      // nodeA 属于 nodeB（较短/更宽泛的为父节点）
      const child = pair.nodeA;
      const parent = pair.nodeB;

      const exists = await edgeExists(db, bookId, child.id, parent.id, '属于');
      if (!exists) {
        await db.execute(
          `INSERT INTO book_kg_edges
            (id, book_id, source_node_id, target_node_id, rel_type, confidence,
             segment_id, chapter_href, char_offset_start, char_offset_end, text_excerpt, cfi, created_at)
           VALUES (?, ?, ?, ?, '属于', 0.7, NULL, NULL, NULL, NULL, NULL, NULL, ?)`,
          [crypto.randomUUID(), bookId, child.id, parent.id, Date.now()],
        );
        hierarchicalCount++;
      }
    }
    // related: 不操作
  }

  return { equivalentCount, hierarchicalCount };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function mergeNodes(db: any, bookId: string, apiKey: string): Promise<void> {
  const nodes = (await db.select(
    `SELECT id, name, type, description, occurrence_count, confidence, cross_para_potential
     FROM book_kg_nodes WHERE book_id = ? AND is_deleted = 0`,
    [bookId],
  )) as DbNode[];

  if (nodes.length < 2) return;

  const pairs = generateCandidatePairs(nodes);
  if (pairs.length === 0) {
    console.log('[phase2] 节点合并：无候选对');
    return;
  }

  console.log(`[phase2] 节点合并候选对：${pairs.length} 对，发送 AI 判断...`);

  const verdicts = await callMergeAi(pairs, apiKey);
  const pairMap = new Map(pairs.map(p => [p.pair_id, p]));
  const { equivalentCount, hierarchicalCount } = await executeMerge(db, bookId, verdicts, pairMap);

  console.log(`[phase2] 节点合并：${equivalentCount} 对 equivalent，${hierarchicalCount} 对 hierarchical`);
}

// ── 步骤二：低质量节点过滤 ────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function filterLowQualityNodes(db: any, bookId: string): Promise<void> {
  const toDelete = (await db.select(
    `SELECT id FROM book_kg_nodes
     WHERE book_id = ?
       AND occurrence_count = 1
       AND confidence < 0.6
       AND is_deleted = 0
       AND id NOT IN (
         SELECT DISTINCT target_node_id FROM book_kg_edges WHERE book_id = ?
       )`,
    [bookId, bookId],
  )) as { id: string }[];

  if (toDelete.length === 0) {
    console.log('[phase2] 低质量节点过滤：无需删除');
    return;
  }

  const now = Date.now();
  for (const row of toDelete) {
    await db.execute(
      'UPDATE book_kg_nodes SET is_deleted = 1, updated_at = ? WHERE id = ?',
      [now, row.id],
    );
  }
  console.log(`[phase2] 低质量节点过滤：${toDelete.length} 个节点标记删除`);
}

// ── 步骤三：根节点识别 ────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function computeInDegree(db: any, bookId: string): Promise<Map<string, number>> {
  const rows = (await db.select(
    `SELECT target_node_id, COUNT(*) as cnt
     FROM book_kg_edges
     WHERE book_id = ? AND rel_type IN ('属于', '支撑', '论述')
       AND target_node_id IN (SELECT id FROM book_kg_nodes WHERE book_id = ? AND is_deleted = 0)
     GROUP BY target_node_id`,
    [bookId, bookId],
  )) as Array<{ target_node_id: string; cnt: number }>;

  const map = new Map<string, number>();
  for (const row of rows) map.set(row.target_node_id, row.cnt);
  return map;
}

const ROOT_SYSTEM_PROMPT = `你是知识图谱分析引擎。从候选节点中选出最能代表整本书核心主题的节点。
输出格式（严格 JSON，无额外文字）：{ "root_node_id": "<id>" }`;

async function callRootSelectAi(
  candidates: DbNode[],
  inDegrees: Map<string, number>,
  bookTitle: string,
  apiKey: string,
): Promise<string | null> {
  const userContent = `书名：${bookTitle}\n\n候选节点：\n${JSON.stringify(
    candidates.map(n => ({
      id: n.id,
      name: n.name,
      type: n.type,
      description: n.description,
      in_degree: inDegrees.get(n.id) ?? 0,
    })),
    null,
    2,
  )}`;

  const raw = await callDeepSeek(ROOT_SYSTEM_PROMPT, userContent, apiKey);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(extractJson(raw)) as { root_node_id: string };
    return parsed.root_node_id ?? null;
  } catch {
    console.warn('[phase2] root select AI parse failed');
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function identifyRootNode(db: any, bookId: string, bookTitle: string, apiKey: string): Promise<void> {
  const inDegrees = await computeInDegree(db, bookId);

  if (inDegrees.size === 0) {
    console.log('[phase2] 根节点识别：无向心关系，跳过');
    return;
  }

  // topK(5) by in-degree
  const sorted = [...inDegrees.entries()].sort((a, b) => b[1] - a[1]);
  const topIds = sorted.slice(0, 5).map(([id]) => id);

  const candidates = (await db.select(
    `SELECT id, name, type, description, occurrence_count, confidence, cross_para_potential
     FROM book_kg_nodes WHERE id IN (${topIds.map(() => '?').join(',')}) AND is_deleted = 0`,
    topIds,
  )) as DbNode[];

  if (candidates.length === 0) {
    console.log('[phase2] 根节点识别：候选节点均已删除，跳过');
    return;
  }

  const rootNodeId = await callRootSelectAi(candidates, inDegrees, bookTitle, apiKey);
  if (!rootNodeId) return;

  // 验证 rootNodeId 在候选中
  const valid = candidates.find(n => n.id === rootNodeId);
  if (!valid) {
    console.warn('[phase2] 根节点识别：AI 返回的 id 不在候选列表中，跳过');
    return;
  }

  await db.execute(
    'UPDATE book_kg_meta SET root_node_id = ?, updated_at = ? WHERE book_id = ?',
    [rootNodeId, Date.now(), bookId],
  );
  console.log(`[phase2] 根节点识别：${valid.name}（${valid.type}）`);
}

// ── 步骤四：跨段落关系识别 ────────────────────────────────────────────────────

const CROSS_PARA_SYSTEM_PROMPT = `你是知识图谱关系分析引擎。根据节点的语义，识别节点之间可能存在的跨段落隐含关系。

关系类型：属于（从属/分类）/ 支撑（论证/举例）/ 论述（claim 对概念的阐释）/ 导致（因果）/ 对立（矛盾/对比）

约束：
- source_id 和 target_id 必须来自传入节点列表的 id，不能相同
- 仅输出你确信存在的关系，保守识别，宁缺毋滥
- 论述关系的 source 必须是 claim 类型节点

输出格式（严格 JSON 数组，无额外文字）：
[{ "source_id": "...", "target_id": "...", "type": "...", "confidence": 0.0 }, ...]
如果没有发现新关系，输出空数组 []`;

async function callCrossParaAi(
  nodes: DbNode[],
  bookTitle: string,
  apiKey: string,
): Promise<AiCrossParaRelation[]> {
  const userContent = `书名：${bookTitle}\n\n节点列表（共 ${nodes.length} 个）：\n${JSON.stringify(
    nodes.map(n => ({ id: n.id, name: n.name, type: n.type, description: n.description })),
    null,
    2,
  )}`;

  const raw = await callDeepSeek(CROSS_PARA_SYSTEM_PROMPT, userContent, apiKey);
  if (!raw) return [];

  try {
    const parsed = JSON.parse(extractJson(raw));
    return Array.isArray(parsed) ? (parsed as AiCrossParaRelation[]) : [];
  } catch {
    console.warn('[phase2] cross-para AI parse failed');
    return [];
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function identifyCrossParaRelations(db: any, bookId: string, bookTitle: string, apiKey: string): Promise<void> {
  const highNodes = (await db.select(
    `SELECT id, name, type, description, occurrence_count, confidence, cross_para_potential
     FROM book_kg_nodes
     WHERE book_id = ? AND cross_para_potential = 'high' AND is_deleted = 0`,
    [bookId],
  )) as DbNode[];

  if (highNodes.length === 0) {
    console.log('[phase2] 跨段落关系：无 high-potential 节点，跳过');
    return;
  }

  const nodeIdSet = new Set(highNodes.map(n => n.id));

  // 预加载所有已有边到内存 Set，避免循环内逐条 SELECT
  const existingEdgeRows = (await db.select(
    'SELECT source_node_id, target_node_id, rel_type FROM book_kg_edges WHERE book_id = ?',
    [bookId],
  )) as Array<{ source_node_id: string; target_node_id: string; rel_type: string }>;
  const edgeSet = new Set(existingEdgeRows.map(e => `${e.source_node_id}|${e.target_node_id}|${e.rel_type}`));

  let newCount = 0;
  const now = Date.now();

  for (let i = 0; i < highNodes.length; i += CROSS_PARA_BATCH_SIZE) {
    const batch = highNodes.slice(i, i + CROSS_PARA_BATCH_SIZE);
    const relations = await callCrossParaAi(batch, bookTitle, apiKey);

    for (const rel of relations) {
      if (!nodeIdSet.has(rel.source_id) || !nodeIdSet.has(rel.target_id)) continue;
      if (rel.source_id === rel.target_id) continue;
      const relType = VALID_EDGE_TYPES.includes(rel.type) ? rel.type : null;
      if (!relType) continue;

      const key = `${rel.source_id}|${rel.target_id}|${relType}`;
      if (edgeSet.has(key)) continue;

      await db.execute(
        `INSERT INTO book_kg_edges
          (id, book_id, source_node_id, target_node_id, rel_type, confidence,
           segment_id, chapter_href, char_offset_start, char_offset_end, text_excerpt, cfi, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?)`,
        [
          crypto.randomUUID(),
          bookId,
          rel.source_id,
          rel.target_id,
          relType,
          typeof rel.confidence === 'number' ? Math.max(0, Math.min(1, rel.confidence)) : 0.5,
          now,
        ],
      );
      edgeSet.add(key);
      newCount++;
    }

    await new Promise(r => setTimeout(r, 0)); // 每批 AI 响应处理完后让出主线程
  }

  console.log(`[phase2] 跨段落关系：新增 ${newCount} 条`);
}

// ── 孤儿边清理（步骤一/二完成后统一执行）────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function cleanupOrphanedEdges(db: any, bookId: string): Promise<void> {
  const deletedIds = (await db.select(
    'SELECT id FROM book_kg_nodes WHERE book_id = ? AND is_deleted = 1',
    [bookId],
  )) as { id: string }[];

  if (deletedIds.length === 0) return;

  const placeholders = deletedIds.map(() => '?').join(',');
  const ids = deletedIds.map(r => r.id);

  const before = (await db.select(
    'SELECT COUNT(*) as cnt FROM book_kg_edges WHERE book_id = ?',
    [bookId],
  )) as { cnt: number }[];

  await db.execute(
    `DELETE FROM book_kg_edges
     WHERE book_id = ?
       AND (source_node_id IN (${placeholders}) OR target_node_id IN (${placeholders}))`,
    [bookId, ...ids, ...ids],
  );

  const after = (await db.select(
    'SELECT COUNT(*) as cnt FROM book_kg_edges WHERE book_id = ?',
    [bookId],
  )) as { cnt: number }[];

  const removed = (before[0]?.cnt ?? 0) - (after[0]?.cnt ?? 0);
  if (removed > 0) console.log(`[phase2] 孤儿边清理：删除 ${removed} 条`);
}

// ── 步骤五：argument_strength ─────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function computeArgumentStrength(db: any, bookId: string): Promise<void> {
  await db.execute(
    `UPDATE book_kg_nodes
     SET argument_strength = COALESCE(
       (SELECT CAST(COUNT(*) AS REAL) FROM book_kg_edges
        WHERE target_node_id = book_kg_nodes.id AND rel_type = '支撑')
       / NULLIF((
         SELECT MAX(cnt) FROM (
           SELECT COUNT(*) as cnt FROM book_kg_edges
           WHERE book_id = ? AND rel_type = '支撑' GROUP BY target_node_id
         )
       ), 0),
       0
     )
     WHERE book_id = ? AND type = 'claim' AND is_deleted = 0`,
    [bookId, bookId],
  );
  console.log('[phase2] argument_strength 计算完成');
}

// ── Meta 状态管理 ─────────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function finalizePhase2(db: any, bookId: string): Promise<void> {
  const now = Date.now();
  await db.execute(
    `UPDATE book_kg_meta
     SET phase2_done = 1, status = 'done', completed_at = ?, updated_at = ?
     WHERE book_id = ?`,
    [now, now, bookId],
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function setPhase2Error(db: any, bookId: string, msg: string): Promise<void> {
  await db.execute(
    "UPDATE book_kg_meta SET status = 'error', error_msg = ?, updated_at = ? WHERE book_id = ?",
    [msg.slice(0, 500), Date.now(), bookId],
  );
}

// ── 测试辅助导出（仅供单元测试使用）────────────────────────────────────────────
export const _testOnly = {
  isCandidatePair,
  normalizeStr,
  generateCandidatePairs,
};

// ── 主入口 ────────────────────────────────────────────────────────────────────

export async function runPhase2(bookId: string, bookTitle: string): Promise<void> {
  if (!isTauri()) return;

  const apiKey = await getApiKey();
  if (!apiKey) {
    console.warn('[phase2] No API key configured, skipping Phase 2');
    return;
  }

  const db = await getDb();

  console.log('[phase2] 开始全局处理...');

  try {
    // 步骤一：节点合并去重
    await mergeNodes(db, bookId, apiKey);
    await new Promise(r => setTimeout(r, 0));

    // 步骤二：低质量节点过滤
    await filterLowQualityNodes(db, bookId);
    await new Promise(r => setTimeout(r, 0));

    // 步骤一・二后清理：删除 source/target 为已删节点的孤儿边
    await cleanupOrphanedEdges(db, bookId);
    await new Promise(r => setTimeout(r, 0));

    // 步骤三：根节点识别
    await identifyRootNode(db, bookId, bookTitle, apiKey);
    await new Promise(r => setTimeout(r, 0));

    // 步骤四：跨段落关系识别
    await identifyCrossParaRelations(db, bookId, bookTitle, apiKey);
    await new Promise(r => setTimeout(r, 0));

    // 步骤五：argument_strength 计算
    await computeArgumentStrength(db, bookId);

    await finalizePhase2(db, bookId);

    const summary = (await db.select(
      `SELECT
         (SELECT COUNT(*) FROM book_kg_nodes WHERE book_id = ? AND is_deleted = 0) AS nodes,
         (SELECT COUNT(*) FROM book_kg_edges WHERE book_id = ? AND source_node_id IN
           (SELECT id FROM book_kg_nodes WHERE book_id = ? AND is_deleted = 0)) AS edges,
         (SELECT root_node_id FROM book_kg_meta WHERE book_id = ?) AS root_node_id`,
      [bookId, bookId, bookId, bookId],
    )) as Array<{ nodes: number; edges: number; root_node_id: string | null }>;

    const s = summary[0];
    console.log(
      `[phase2] ✅ 完成 — 存活节点 ${s?.nodes ?? 0} 个 | 关系 ${s?.edges ?? 0} 条 | 根节点 ID: ${s?.root_node_id ?? '无'}`,
    );
  } catch (err) {
    await setPhase2Error(db, bookId, String(err));
    throw err;
  }
}
