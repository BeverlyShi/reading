/**
 * styleResolver.ts — 把库里存的样式预设引用解析成一组可以直接写进 CSS 的 token（画布资产 V2.1 · 批 3）
 *
 * 三层叠加：主题（App.css 的 :root，宿主 DOM 自己有）→ 画布级预设 → 区域级预设。这里只负责
 * 后两层——主题那一层由宿主 DOM 天然提供，覆盖值以内联 CSS 变量写在画布容器与区域节点上，
 * 卡片与内容块靠级联吃到（React Flow 的节点 DOM 是平铺的，区域那层得由画布层逐个卡片写，
 * 见 CanvasInner）。
 *
 * 预设行是不可变版本，所以按 (id, version) 取，不看 status——发布后被 retire 的那一版，
 * 已经应用它的画布照旧按当时那份 token 渲染。值一律过 pickCanvasTokens：AI 写的东西只准
 * 覆盖白名单里的画布变量，且值要过沙箱安全校验。
 */
import type { JsonValue } from '@reading/core/presentation';
import { pickCanvasTokens } from '@/services/canvas/tokenSafety';
import type { DbLike } from '@/services/canvas/dbUtil';
import { getDb } from '@/services/db';

export interface ResolvedCanvasStyle {
  /** 画布级预设的 token 覆盖（没有预设就是空对象） */
  canvas: Record<string, string>;
  /** 区域 id → 该区域的 token 覆盖（只有设了覆盖的区域才在表里） */
  regions: Map<string, Record<string, string>>;
}

interface StyleRefRow {
  entity_id: string;
  style_ref_json: string | null;
}

interface PresetRow {
  id: string;
  version: number;
  tokens_json: string;
}

const EMPTY: ResolvedCanvasStyle = { canvas: {}, regions: new Map() };

function parseRef(raw: string | null | undefined): { id: string; version: number } | null {
  if (!raw) return null;
  let value: JsonValue;
  try {
    value = JSON.parse(raw) as JsonValue;
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { id, version } = value as { id?: unknown; version?: unknown };
  return typeof id === 'string' && typeof version === 'number' ? { id, version } : null;
}

function parseTokens(raw: string): Record<string, string> {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const strings: Record<string, string> = {};
  for (const [name, token] of Object.entries(value as Record<string, unknown>)) {
    if (typeof token === 'string') strings[name] = token;
  }
  return pickCanvasTokens(strings);
}

export async function resolveCanvasStyleTokens(
  topicId: string,
  db?: DbLike,
): Promise<ResolvedCanvasStyle> {
  const database = db ?? await getDb();
  const [presentations, bindings] = await Promise.all([
    database.select<Array<{ canvas_style_json: string | null }>>(
      'SELECT canvas_style_json FROM canvas_presentations WHERE topic_id = ?',
      [topicId],
    ),
    database.select<StyleRefRow[]>(
      `SELECT entity_id, style_ref_json FROM canvas_presentation_bindings
       WHERE topic_id = ? AND entity_type = 'region' AND style_ref_json IS NOT NULL`,
      [topicId],
    ),
  ]);
  const canvasRef = parseRef(presentations[0]?.canvas_style_json);
  const regionRefs = new Map<string, { id: string; version: number }>();
  for (const row of bindings) {
    const ref = parseRef(row.style_ref_json);
    if (ref) regionRefs.set(row.entity_id, ref);
  }
  const wanted = [...(canvasRef ? [canvasRef] : []), ...regionRefs.values()];
  if (wanted.length === 0) return { canvas: {}, regions: new Map() };

  // 引用条数是「画布 1 条 + 每块区域 1 条」的量级，直接按 id 拉回来再在内存里对版本
  const ids = [...new Set(wanted.map(ref => ref.id))];
  const rows = await database.select<PresetRow[]>(
    `SELECT id, version, tokens_json FROM canvas_style_presets
     WHERE id IN (${ids.map(() => '?').join(',')})`,
    ids,
  );
  const byKey = new Map(rows.map(row => [`${row.id}:${row.version}`, parseTokens(row.tokens_json)]));
  const regions = new Map<string, Record<string, string>>();
  for (const [regionId, ref] of regionRefs) {
    const tokens = byKey.get(`${ref.id}:${ref.version}`);
    if (tokens && Object.keys(tokens).length) regions.set(regionId, tokens);
  }
  return {
    canvas: (canvasRef && byKey.get(`${canvasRef.id}:${canvasRef.version}`)) || {},
    regions,
  };
}

/** 画布只知道自己在哪个项目上，主题 id 得从 projects 反查一次（同 presentation/locks 的口径）。 */
export async function resolveCanvasStyleTokensForProject(
  projectId: string,
): Promise<ResolvedCanvasStyle> {
  const db = await getDb();
  const projects = await db.select<Array<{ topic_id: string }>>(
    `SELECT source_topic_id AS topic_id FROM projects
     WHERE id = ? AND is_deleted = 0 AND source_topic_id IS NOT NULL`,
    [projectId],
  );
  const topicId = projects[0]?.topic_id;
  return topicId ? resolveCanvasStyleTokens(topicId, db) : EMPTY;
}
