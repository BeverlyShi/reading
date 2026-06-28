/**
 * islandGroupingService.ts — 群岛模型 · 主题簇语义分组成岛（BEV-271 / BEV-272 · P1）
 *
 * 取本镜头的顶层主题簇（title + 代表节点 label）→ 一次 DeepSeek 调用聚成 2–7 个「岛」+ 岛名
 * → 落 canvas_islands + 簇 island_id。无 API key / 调用或解析失败 → 走确定性兜底聚类（词面重叠
 * 贪心凝聚），保证「无 key 不报错、重跑稳定」。
 *
 * 仿 canvasClusterDedupService 的 appFetch/getApiKey/parseJsonLoose 调用范式；纯逻辑核心
 * （targetIslandCount / fallbackGroup / parseIslandGrouping）与网络/DB 解耦，便于单测。
 *
 * 兜底实现说明：BEV-272 计划里「无 key 兜底用 P0 簇向量聚类」依赖 BEV-267（簇向量基建）。
 * 在 BEV-267 落地前，此处以**簇文本词面重叠**做等价的语义近邻聚类（复用 dedup 引擎的 tokenize/
 * overlap），接口不变；BEV-267 就绪后把 fallbackGroup 的相似度换成余弦即可，调用方零改动。
 */

import { appFetch } from './httpClient';
import { getApiKey } from './translationService';
import { parseJsonLoose } from './jsonParse';
import { EXTRACT_MODEL, THINKING_OFF } from './deepseekModels';
import { isTauri } from './env';
import { reprOf, reprText, tokenize, overlap, type ClusterRepr } from './canvasClusterDedupService';
import {
  loadScope, loadIslands, deleteIsland, insertIsland, assignClusterToIsland,
  type CanvasScope, type CanvasIsland,
} from './canvasService';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

/** 岛数量上下限（BEV-272 待确认项落定：LLM 在 2–7 内自定，兜底按规模派生后夹取） */
export const ISLAND_MIN = 2;
export const ISLAND_MAX = 7;

export interface IslandGroup {
  /** 岛名（LLM 起草 / 兜底取代表簇标题） */
  name: string;
  clusterIds: string[];
}

// ── 纯逻辑 ────────────────────────────────────────────────────────────────────

/** 兜底聚类的目标岛数：簇很少（≤2）不分岛（合一），否则约 n/3，夹在 [2,7]。 */
export function targetIslandCount(n: number): number {
  if (n <= 2) return 1;
  return Math.min(ISLAND_MAX, Math.max(ISLAND_MIN, Math.round(n / 3)));
}

/** 岛名 = 代表簇标题（代表 = 节点最多者，并列取标题更长者）。 */
function pickName(members: ClusterRepr[]): string {
  const rep = members
    .slice()
    .sort((a, b) => b.nodeLabels.length - a.nodeLabels.length || b.title.length - a.title.length)[0];
  return rep?.title.trim() || '未命名岛';
}

/**
 * 兜底分组（纯函数、确定性）：每簇先各自成组，反复合并「词面重叠最高」的一对，
 * 直到岛数 ≤ target 或再无正重叠（宁可多岛也不强行并无关簇）。输入顺序固定 → 重跑稳定。
 */
export function fallbackGroup(reprs: ClusterRepr[]): IslandGroup[] {
  if (reprs.length === 0) return [];
  let groups = reprs.map(r => ({ members: [r], tokens: tokenize(reprText(r)) }));
  const target = targetIslandCount(reprs.length);

  while (groups.length > target) {
    let bestI = -1, bestJ = -1, bestScore = 0;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const s = overlap(groups[i].tokens, groups[j].tokens);
        if (s > bestScore) { bestScore = s; bestI = i; bestJ = j; }
      }
    }
    if (bestScore <= 0) break; // 再无语义重叠 → 停止合并
    const merged = {
      members: [...groups[bestI].members, ...groups[bestJ].members],
      tokens: new Set([...groups[bestI].tokens, ...groups[bestJ].tokens]),
    };
    groups = groups.filter((_, k) => k !== bestI && k !== bestJ);
    groups.push(merged);
  }
  return groups.map(g => ({ name: pickName(g.members), clusterIds: g.members.map(m => m.id) }));
}

interface RawIslands { islands?: Array<{ name?: unknown; members?: unknown }> }

/**
 * 解析 LLM 分组：members 为簇编号（reprs 下标）。非法/越界/重复编号丢弃；
 * 漏掉的簇各自成岛（绝不丢簇 → 永远全覆盖）。空岛丢弃。
 */
export function parseIslandGrouping(raw: RawIslands | null | undefined, reprs: ClusterRepr[]): IslandGroup[] {
  const byIdx = reprs.map(r => r.id);
  const assigned = new Set<string>();
  const out: IslandGroup[] = [];

  const islands = Array.isArray(raw?.islands) ? raw!.islands : [];
  for (const isl of islands) {
    const members = Array.isArray(isl?.members) ? isl.members : [];
    const ids: string[] = [];
    for (const m of members) {
      const idx = typeof m === 'number' ? m : Number(m);
      if (!Number.isInteger(idx) || idx < 0 || idx >= byIdx.length) continue;
      const id = byIdx[idx];
      if (assigned.has(id)) continue;
      assigned.add(id);
      ids.push(id);
    }
    if (ids.length === 0) continue;
    const name = typeof isl?.name === 'string' && isl.name.trim()
      ? isl.name.trim()
      : pickName(reprs.filter(r => ids.includes(r.id)));
    out.push({ name, clusterIds: ids });
  }

  for (const r of reprs) {
    if (!assigned.has(r.id)) out.push({ name: pickName([r]), clusterIds: [r.id] });
  }
  return out;
}

// ── LLM 分组（一次调用）+ 兜底 ────────────────────────────────────────────────

const SYSTEM_PROMPT =
  '你在为「知识研究画布」把若干主题簇聚成几个「岛」（语义相近的簇归到同一个岛）。只输出 JSON，不要任何多余文字。';

function buildUserPrompt(reprs: ClusterRepr[]): string {
  const maxK = Math.min(ISLAND_MAX, reprs.length);
  const lines = reprs.map((r, i) => `[${i}] 标题：${r.title}；节点：${r.nodeLabels.join('、') || '（无）'}`);
  return `给你 ${reprs.length} 个【主题簇】（编号 + 标题 + 代表节点）。请按语义相近程度把它们聚成 ${ISLAND_MIN} 到 ${maxK} 个岛：
- 每个岛是一组语义相关的簇，配一个 2-8 字的中文岛名（概括该岛主题）。
- 每个簇必须且只能属于一个岛，用簇编号（上面的方括号数字）引用。
- 宁可少分几个大岛，也不要把每个簇都单独成岛。

【主题簇】
${lines.join('\n')}

只返回如下 JSON：
{"islands":[{"name":"岛名","members":[0,2]},{"name":"另一岛","members":[1,3]}]}`;
}

/**
 * 把主题簇聚成岛。优先 LLM；无 key / 调用失败 / 解析失败 → 确定性兜底聚类。永不抛错。
 */
export async function groupClustersIntoIslands(reprs: ClusterRepr[]): Promise<IslandGroup[]> {
  if (reprs.length === 0) return [];
  if (reprs.length <= 2) return fallbackGroup(reprs); // 1–2 簇无需 LLM，合一即可

  try {
    const apiKey = await getApiKey();
    if (!apiKey) return fallbackGroup(reprs);

    const res = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: EXTRACT_MODEL,
        thinking: THINKING_OFF,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserPrompt(reprs) },
        ],
        temperature: 0.1,
        max_tokens: 1024,
      }),
    });
    if (!res.ok) return fallbackGroup(reprs);
    const data = await res.json();
    const choice = data?.choices?.[0];
    if (choice?.finish_reason === 'length') return fallbackGroup(reprs);
    const content = choice?.message?.content ?? '';
    const groups = parseIslandGrouping(parseJsonLoose<RawIslands>(content), reprs);
    // LLM 没给出任何有效分组（全靠覆盖兜底成单簇岛）→ 视为无效，转确定性兜底
    return groups.some(g => g.clusterIds.length > 1) ? groups : fallbackGroup(reprs);
  } catch (e) {
    console.warn('[island-grouping] LLM 分组失败，走兜底聚类:', e);
    return fallbackGroup(reprs);
  }
}

// ── 落库（重新分组 / 「整理」）───────────────────────────────────────────────

/**
 * 找候选簇最相似的岛（BEV-276 新簇吸附）。当前用词面重叠近邻（BEV-267 簇向量就绪后换余弦质心）。
 * 取与岛内任一成员簇重叠最高者；全无重叠 → null（不强行吸附，留「未分组」由用户处置）。
 */
export function nearestIslandByText(cand: ClusterRepr, islandMembers: Map<string, ClusterRepr[]>): string | null {
  const candTokens = tokenize(reprText(cand));
  if (candTokens.size === 0) return null;
  let best: string | null = null, bestScore = 0;
  for (const [islandId, members] of islandMembers) {
    let score = 0;
    for (const m of members) score = Math.max(score, overlap(candTokens, tokenize(reprText(m))));
    if (score > bestScore) { bestScore = score; best = islandId; }
  }
  return bestScore > 0 ? best : null;
}

/**
 * 「整理」（BEV-276；BEV-277/T6 退为事后清理工具）：新簇落岛已在提炼链按四态完成，这里只做
 * 「合并漂移岛 / 拆过大岛」式的手动重排——重跑分组，但**尊重用户表达过的意图**：
 * pin 了位置（positionLocked）或手改过名（titleLocked）的岛及其成员簇原样保留、不参与重组；
 * 只对「不属于任何保留岛」的顶层主题簇重新分组成新岛。仅 Tauri。
 * 返回当前全部岛（保留的 + 新建的）。新岛位置留 0,0、locked=false，由渲染层装箱避开保留岛后落位。
 */
export async function regroupIslands(scope: CanvasScope): Promise<CanvasIsland[]> {
  if (!isTauri()) return [];
  const { clusters, nodes } = await loadScope(scope);
  const islands = await loadIslands(scope);
  const tops = clusters.filter(c => c.parentClusterId === null);
  if (tops.length === 0) return islands;

  // 保留用户表达过意图的岛：pin 了位置 或 手改过名（T4 的 titleLocked）——整理不该冲掉它们的名字/位置。
  const preserved = new Set(islands.filter(i => i.positionLocked || i.titleLocked).map(i => i.id));
  // 删除非保留岛（其簇 island_id 置空，待重分组）；保留岛及其簇不动
  for (const isl of islands) if (!preserved.has(isl.id)) await deleteIsland(isl.id);

  const freeTops = tops.filter(c => !(c.islandId && preserved.has(c.islandId)));
  const keptPreserved = islands.filter(i => preserved.has(i.id));
  if (freeTops.length === 0) return keptPreserved;

  const reprs = freeTops.map(c => reprOf(c, nodes));
  const groups = await groupClustersIntoIslands(reprs);

  const now = Date.now();
  const bookId = scope.kind === 'book' ? scope.id : null;
  const projectId = scope.kind === 'project' ? scope.id : null;

  const made: CanvasIsland[] = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const island: CanvasIsland = {
      id: crypto.randomUUID(),
      bookId, projectId,
      title: g.name, titleLocked: false,
      positionX: 0, positionY: 0, positionLocked: false,
      createdAt: now + i, // +i：与分组顺序一致的稳定排序
    };
    await insertIsland(island);
    for (const cid of g.clusterIds) await assignClusterToIsland(cid, island.id);
    made.push(island);
  }
  return [...keptPreserved, ...made];
}
