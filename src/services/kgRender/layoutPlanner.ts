import { getDb } from '../db';
import { getApiKey } from '../translationService';
import { appFetch } from '../httpClient';
import type { GraphData } from './graphBuilder';

// ── 常量 ──────────────────────────────────────────────────────────────────────

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
const TIMEOUT_MS = 30_000;
const MAX_NODES_IN_PROMPT = 60;

// ── 内部类型 ──────────────────────────────────────────────────────────────────

interface LayoutPlanRaw {
  layout_type: 'tree' | 'flow' | 'bubble';
  content_type: 'argumentative' | 'instructional' | 'narrative' | 'mixed';
  root_node_id: string;
  tree_confidence: number;
  reasoning: string;
  tree_structure: Array<{ node_id: string; parent_id: string | null; depth: number }>;
}

interface PromptNode {
  id: string;
  type: string;
  name: string;
  score: number;
}

interface PromptRelation {
  source: string;
  target: string;
  type: string;
}

// ── 对外导出类型 ──────────────────────────────────────────────────────────────

export interface LayoutPlan {
  layout_type: 'tree' | 'flow' | 'bubble';
  content_type: 'argumentative' | 'instructional' | 'narrative' | 'mixed';
  root_node_id: string;
  tree_confidence: number;
  reasoning: string;
  tree_structure: Array<{ node_id: string; parent_id: string | null; depth: number }>;
}

// ── Prompt ────────────────────────────────────────────────────────────────────

const LAYOUT_SYSTEM_PROMPT = `你是一位知识图谱布局规划师。给定一本书的知识节点和向心关系，你需要：

1. 判断书籍内容类型：
   - argumentative（论证类）：以观点/论据为主，如商业、哲学、自我提升类书籍
   - instructional（说明类）：以概念/步骤为主，如技术、科学类书籍
   - narrative（叙事类）：以人物/事件为主，如小说、传记、历史类书籍
   - mixed（混合）：无明显主导类型

2. 根据内容类型选择布局方案：
   - tree（树形图）→ argumentative
   - flow（流程图）→ instructional / narrative
   - bubble（气泡图）→ mixed，或层级关系不清晰时

3. 从向心关系（属于/支撑/论述）中选出构成主干层级的关系，输出父子树结构。
   确定唯一最核心的根节点（parent_id 为 null）。

返回 JSON 对象，包含以下字段：
  layout_type, content_type, root_node_id,
  tree_confidence（0-1，你对所输出树结构质量的自评），
  reasoning（中文简短说明，1-2句），
  tree_structure（数组，每项含 node_id / parent_id / depth）`;

// ── 辅助函数 ──────────────────────────────────────────────────────────────────

function extractJson(raw: string): string {
  const fenced = raw.match(/```json\s*([\s\S]*?)```/);
  if (fenced) return fenced[1].trim();
  const fenced2 = raw.match(/```\s*([\s\S]*?)```/);
  if (fenced2) return fenced2[1].trim();
  // 优先匹配对象（LayoutPlan 始终是 JSON 对象，不是数组）
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) return raw.slice(start, end + 1);
  const arrStart = raw.indexOf('[');
  const arrEnd = raw.lastIndexOf(']');
  if (arrStart !== -1 && arrEnd !== -1 && arrEnd > arrStart) return raw.slice(arrStart, arrEnd + 1);
  return raw.trim();
}

async function callDeepSeek(system: string, user: string, apiKey: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        max_tokens: 4000,
        temperature: 0.1,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn(`[layoutPlanner] DeepSeek error: ${res.status}`);
      return '';
    }
    const json = await res.json();
    if (json.choices?.[0]?.finish_reason === 'length') {
      console.warn('[layoutPlanner] response truncated (finish_reason=length), increase max_tokens');
    }
    return json.choices?.[0]?.message?.content ?? '';
  } catch (err) {
    console.warn('[layoutPlanner] fetch error:', err);
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function buildPromptInput(graphData: GraphData): {
  input: { nodes: PromptNode[]; centripetal_relations: PromptRelation[] };
  truncated: boolean;
} {
  const sorted = [...graphData.nodes].sort((a, b) => b.score - a.score);
  const truncated = sorted.length > MAX_NODES_IN_PROMPT;
  const topNodes = sorted.slice(0, MAX_NODES_IN_PROMPT);
  const topIds = new Set(topNodes.map(n => n.id));

  const nodes: PromptNode[] = topNodes.map(n => ({
    id: n.id,
    type: n.type,
    name: n.name,
    score: Math.round(n.score * 100) / 100,
  }));

  const centripetal_relations: PromptRelation[] = graphData.centripetalEdges
    .filter(e => topIds.has(e.source_node_id) && topIds.has(e.target_node_id))
    .map(e => ({ source: e.source_node_id, target: e.target_node_id, type: e.rel_type }));

  return { input: { nodes, centripetal_relations }, truncated };
}

function hasCycle(
  structure: Array<{ node_id: string; parent_id: string | null }>,
): boolean {
  const children: Record<string, string[]> = {};
  const allIds = new Set<string>();

  for (const n of structure) {
    allIds.add(n.node_id);
    if (n.parent_id !== null) {
      (children[n.parent_id] ??= []).push(n.node_id);
    }
  }

  const visited = new Set<string>();
  const inStack = new Set<string>();

  function dfs(id: string): boolean {
    if (inStack.has(id)) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    inStack.add(id);
    for (const child of children[id] ?? []) {
      if (dfs(child)) return true;
    }
    inStack.delete(id);
    return false;
  }

  for (const id of allIds) {
    if (!visited.has(id) && dfs(id)) return true;
  }
  return false;
}

function validateAndNormalize(raw: LayoutPlanRaw, nodeIds: Set<string>): LayoutPlan {
  const bubble = (): LayoutPlan => ({
    layout_type: 'bubble',
    content_type: raw.content_type ?? 'mixed',
    root_node_id: raw.root_node_id ?? '',
    tree_confidence: raw.tree_confidence ?? 0,
    reasoning: raw.reasoning ?? '',
    tree_structure: [],
  });

  if (!raw.root_node_id || !nodeIds.has(raw.root_node_id)) return bubble();

  const structure = Array.isArray(raw.tree_structure) ? raw.tree_structure : [];
  const roots = structure.filter(n => n.parent_id === null);
  if (roots.length !== 1) return bubble();

  if (hasCycle(structure)) return bubble();

  if ((raw.tree_confidence ?? 0) < 0.5) return bubble();

  return {
    layout_type: raw.layout_type,
    content_type: raw.content_type,
    root_node_id: raw.root_node_id,
    tree_confidence: raw.tree_confidence,
    reasoning: raw.reasoning ?? '',
    tree_structure: structure,
  };
}

// ── 主入口 ────────────────────────────────────────────────────────────────────

export async function planLayout(bookId: string, graphData: GraphData): Promise<LayoutPlan> {
  const db = await getDb();

  // 1. 缓存读取
  try {
    const rows = (await db.select('SELECT layout_json FROM book_kg_meta WHERE book_id = ?', [
      bookId,
    ])) as Array<{ layout_json: string | null }>;
    if (rows[0]?.layout_json) {
      return JSON.parse(rows[0].layout_json) as LayoutPlan;
    }
  } catch {
    // 缓存缺失或解析失败，继续走 AI
  }

  const nodeIds = new Set(graphData.nodes.map(n => n.id));

  const bubbleFallback: LayoutPlan = {
    layout_type: 'bubble',
    content_type: 'mixed',
    root_node_id: graphData.nodes[0]?.id ?? '',
    tree_confidence: 0,
    reasoning: 'fallback',
    tree_structure: [],
  };

  // 2. 构造 prompt 输入
  const { input, truncated } = buildPromptInput(graphData);

  // 3. 获取 API Key
  const apiKey = await getApiKey();
  if (!apiKey) return bubbleFallback;

  // 4. 构造用户消息
  const nodeLabel = truncated
    ? `仅展示高分节点，共 ${input.nodes.length} 个`
    : `共 ${input.nodes.length} 个`;
  const userContent =
    `书籍知识节点（${nodeLabel}）：\n${JSON.stringify(input.nodes)}` +
    `\n\n向心关系（属于/支撑/论述）：\n${JSON.stringify(input.centripetal_relations)}`;

  // 5. 调用 LLM
  const raw = await callDeepSeek(LAYOUT_SYSTEM_PROMPT, userContent, apiKey);
  if (!raw) return bubbleFallback;

  // 6. 解析
  let parsed: LayoutPlanRaw;
  try {
    parsed = JSON.parse(extractJson(raw)) as LayoutPlanRaw;
  } catch {
    console.warn('[layoutPlanner] JSON parse failed, raw:', raw.slice(0, 300));
    return bubbleFallback;
  }

  // 7. 校验与降级
  const plan = validateAndNormalize(parsed, nodeIds);

  // 8. 写入缓存
  try {
    await db.execute(
      'UPDATE book_kg_meta SET layout_json = ?, layout_type = ?, root_node_id = ?, updated_at = ? WHERE book_id = ?',
      [JSON.stringify(plan), plan.layout_type, plan.root_node_id, Date.now(), bookId],
    );
  } catch (err) {
    console.warn('[layoutPlanner] cache write failed:', err);
  }

  return plan;
}

// ── 测试导出（仅供单元测试）──────────────────────────────────────────────────

export const _testOnly = { buildPromptInput, validateAndNormalize, hasCycle, extractJson };
