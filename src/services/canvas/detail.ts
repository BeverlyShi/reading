/**
 * canvas/detail.ts — 节点富详情（NodeDetail）与积木（Section）的校验、序列化、解析。
 * 读写两侧共用的单一事实源；本组函数永不抛错（坏积木只丢自己）。
 */
import type {
  Section, NodeDetail, NodeSubCard, SubCardItem, CanvasArchetype, SubLayout, NodeRole,
} from './types';

const VALID_ROLES: NodeRole[] = ['concept', 'point'];

// ── 积木校验（S2 写入侧 normalizeGraph 与 S1 读取侧 parseNodeDetail 共用，单一事实源）──────
// 铁律：坏积木只丢自己（返回 null），绝不连累节点其余部分或整次提炼。本组函数永不抛错。

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const trimmed = (v: unknown): string => str(v).trim();

/**
 * 逐积木形状校验 + 净化。按 type 分派；返回净化后的合法 Section，或 null（该积木被丢弃）。
 * 规则与 BEV-129 正文「契约 3」矩阵一致：
 *  text     — body 非空
 *  list     — items 过滤空串后非空
 *  table    — headers 非空；每行规整到 headers.length（截断/补空串）；无有效行 → 丢
 *  timeline — 每项 {time,label} 均为串，缺则丢该项；项空 → 丢
 *  quote    — body 非空（source 可选）
 *  未知 type — 丢
 * title 缺失统一兜底 ''。
 */
export function validateSection(raw: unknown): Section | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const title = trimmed(o.title);
  // BEV-297：块 id 白名单放行（非空串才算有；其余未知字段照旧剥除）
  const id = typeof o.id === 'string' && o.id.trim() ? o.id.trim() : undefined;
  const withId = <S extends Section>(s: S): S => (id ? { ...s, id } : s);

  switch (o.type) {
    case 'text': {
      const body = trimmed(o.body);
      return body ? withId({ type: 'text', title, body }) : null;
    }
    case 'list': {
      if (!Array.isArray(o.items)) return null;
      const items = o.items.map(trimmed).filter(Boolean);
      return items.length ? withId({ type: 'list', title, items }) : null;
    }
    case 'table': {
      if (!Array.isArray(o.headers)) return null;
      const headers = o.headers.map(trimmed);
      if (headers.length === 0) return null;
      const rawRows = Array.isArray(o.rows) ? o.rows : [];
      const rows = rawRows
        .filter(Array.isArray)
        .map(r => {
          const cells = (r as unknown[]).map(trimmed).slice(0, headers.length);
          while (cells.length < headers.length) cells.push('');
          return cells;
        })
        .filter(r => r.some(Boolean)); // 整行皆空则丢
      return rows.length ? withId({ type: 'table', title, headers, rows }) : null;
    }
    case 'timeline': {
      if (!Array.isArray(o.items)) return null;
      // BEV-297：time 改为可选（因果链步骤没有时间点属合法），label 仍必填
      const items = o.items
        .filter((it): it is Record<string, unknown> => !!it && typeof it === 'object')
        .map(it => ({ time: trimmed(it.time), label: trimmed(it.label) }))
        .filter(it => it.label);
      if (!items.length) return null;
      const loop = trimmed(o.loop); // BEV-297：链末回环说明，可选
      return withId(loop ? { type: 'timeline', title, items, loop } : { type: 'timeline', title, items });
    }
    case 'quote': {
      const body = trimmed(o.body);
      if (!body) return null;
      const source = trimmed(o.source);
      return withId(source ? { type: 'quote', title, body, source } : { type: 'quote', title, body });
    }
    default:
      return null;
  }
}

/** 净化整个 sections 数组：非数组 → []；逐项过 validateSection，丢 null。永不抛错。 */
export function sanitizeSections(raw: unknown): Section[] {
  if (!Array.isArray(raw)) return [];
  const out: Section[] = [];
  for (const item of raw) {
    const s = validateSection(item);
    if (s) out.push(s);
  }
  return out;
}

/** BEV-297：给缺 id 的积木分配 id（不改动已有 id；不改动入参对象）。 */
export function ensureSectionIds(sections: Section[]): Section[] {
  return sections.map(s => (s.id ? s : { ...s, id: crypto.randomUUID() }));
}

/**
 * BEV-297：detail 落库统一出口——写入时给每块积木补 id 后序列化。
 * 所有 detail_json 写入点一律经此（AI 落卡 / 手动编辑 / fork 同轨），读取侧不补（见 Section 注释）。
 */
export function serializeNodeDetail(detail: NodeDetail | null | undefined): string | null {
  if (!detail) return null;
  return JSON.stringify({ ...detail, sections: ensureSectionIds(detail.sections) });
}

/**
 * 解析 canvas_nodes.detail_json → NodeDetail。能 parse 成对象且 sections 是数组才继续；
 * sections 经 sanitizeSections 逐积木净化（与抽取写入侧同一套规则）。
 * parse 失败 / 非对象 / sections 非数组 → 返回 null（渲染层回退小标签）。本函数永不抛错，
 * 故 loadCanvas 中单个脏节点只会回退成 detail=null，绝不连累整批加载。
 */
const VALID_ARCHETYPES: CanvasArchetype[] = ['points', 'chain', 'contrast', 'unit', 'problem_solution', 'metric', 'hierarchy'];

const VALID_SUB_LAYOUTS: SubLayout[] = ['points', 'chain', 'contrast', 'metric', 'unit'];
const SUB_MAX_ITEMS = 12;   // 每层条目上限（与写入侧一致）
const SUB_MAX_DEPTH = 2;    // 子卡内部最大层数：items(1) → children(2)；更深剪枝

/** BEV-294 / PR3：容错解析子卡条目（递归）。坏形状剪枝、超深剪枝，永不抛错。 */
function parseSubItems(raw: unknown, depth: number): SubCardItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(it => (it && typeof it === 'object' ? it as Record<string, unknown> : {}))
    .filter(it => typeof it.label === 'string' && (it.label as string).trim().length > 0)
    .slice(0, SUB_MAX_ITEMS)
    .map(it => {
      const item: SubCardItem = {
        label: (it.label as string).trim(),
        slot: typeof it.slot === 'string' ? it.slot : null,
      };
      if (VALID_SUB_LAYOUTS.includes(it.layout as SubLayout)) item.layout = it.layout as SubLayout;
      if (typeof it.value === 'string' && it.value.trim()) item.value = it.value.trim();
      if (typeof it.role === 'string' && it.role.trim()) item.role = it.role.trim();
      if (typeof it.loop === 'string' && it.loop.trim()) item.loop = it.loop.trim();
      if (it.origin === 'user' || it.origin === 'user-edited') item.origin = it.origin;
      if (depth < SUB_MAX_DEPTH) {
        const kids = parseSubItems(it.children, depth + 1);
        if (kids.length > 0) item.children = kids;
      }
      return item;
    });
}

/** 容错解析子卡（detail_json.subCard）：版式合法 + items 为数组才取，否则视为无子卡。永不抛错。 */
function parseSubCard(raw: unknown): NodeSubCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (!VALID_ARCHETYPES.includes(o.archetype as CanvasArchetype) || !Array.isArray(o.items)) return null;
  const items = parseSubItems(o.items, 1);
  if (items.length === 0) return null;
  return {
    ...(typeof o.loop === 'string' && o.loop.trim() ? { loop: o.loop.trim() } : {}),
    archetype: o.archetype as CanvasArchetype,
    title: typeof o.title === 'string' ? o.title : '',
    items,
  };
}

export function parseNodeDetail(raw: string | null): NodeDetail | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    if (!o || typeof o !== 'object' || !Array.isArray(o.sections)) return null;
    const detail: NodeDetail = {
      role: VALID_ROLES.includes(o.role as NodeRole) ? (o.role as NodeRole) : 'point',
      summary: typeof o.summary === 'string' ? o.summary : '',
      sections: sanitizeSections(o.sections),
    };
    // 仅在确有子卡时才带 subCard 键，保持无子卡节点的 detail 形状不变（向后兼容）。
    const sub = parseSubCard(o.subCard);
    if (sub) detail.subCard = sub;
    // BEV-294 / PR6：来源记账透传（缺省不带键 = 'ai'）
    if (o.origin === 'user' || o.origin === 'user-edited') detail.origin = o.origin;
    return detail;
  } catch {
    return null;
  }
}
