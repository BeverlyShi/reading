/**
 * canvasService.ts — 对话驱动画布（BEV-113 / C1 BEV-118）落库层
 *
 * 负责 canvas_clusters / canvas_nodes / canvas_edges 三表的读写。
 * 内存状态由 canvasStore（Zustand）持有；本文件只管 SQLite。
 * 沿用项目惯例：前端通过 @tauri-apps/plugin-sql 直接读写，isTauri() 守卫。
 */

import { invoke } from '@tauri-apps/api/core';
import { getDb } from './db';
import { isTauri } from './env';

// ── 类型 ──────────────────────────────────────────────────────────────────────

export type RelationshipType = 'caused_by' | 'composed_of' | 'contrasts_with' | 'supports' | 'addresses';
export type EdgeSource = 'batch' | 'user';

/**
 * 画布范围（BEV-157 / A-3）：一面画布锚定在「一本书」或「一个项目」。
 * book 镜头 = 单书画布（现状）；project 镜头 = 项目全景（成员书 live 引用 ∪ 项目归纳）。
 * 锚点在 DB 层多态：canvas_* 三表 book_id / project_id 恰好一个非空（v20 CHECK）。
 */
export type ScopeKind = 'book' | 'project';
export interface CanvasScope { kind: ScopeKind; id: string }
/** scope 的稳定字符串键（并发守卫 / Map 键用），如 'book:xxx' / 'project:yyy' */
export const scopeKey = (s: CanvasScope): string => `${s.kind}:${s.id}`;
/**
 * scope → SQL 锚点列名的**运行时**白名单（闭合映射表，非纯类型注解——类型会被擦除，
 * `as any` 即可绕过）。凡按镜头拼列名的 SQL 一律取自这里，禁止改为动态来源。
 */
const SCOPE_COL = { book: 'book_id', project: 'project_id' } as const;
/** 实体来源：AI 提炼产出 vs 用户手动创建/修改（BEV-152） */
export type EntitySource = 'ai' | 'user';
/** 连线端点类型：连的是节点还是簇（BEV-152，支撑簇连线 BEV-154） */
export type EndpointKind = 'node' | 'cluster';
/**
 * 接地状态（BEV-173 / A-5，读时派生、不落库）：project 锚研究节点的来源书是否还在项目里。
 * grounded=来源齐全 / partial=部分来源缺失 / ungrounded=出处全失（未接地）。
 * 无来源映射的节点不标（视为 grounded）。
 */
export type Grounding = 'grounded' | 'partial' | 'ungrounded';

// ── 富节点结构化分区（C 方案 BEV-128 / S1）──────────────────────────────────────
// concept = 核心概念富节点 | point = 机制/论点节点（任何 role 都可携带 sections）
export type NodeRole = 'concept' | 'point';

// 节点内「积木」起步集 5 种，数据形状与原型 prototype/canvas-c-demo.html 的 sectionHTML 逐字对齐
// BEV-297：每块积木有自己的 id（写入层分配，见 serializeNodeDetail）——块级编辑/引用/逐块追问的地基。
// 存量 JSON 无 id 属合法（读取不补，下次写入时补齐）。
interface SectionText     { type: 'text';     id?: string; title: string; body: string }
interface SectionList     { type: 'list';     id?: string; title: string; items: string[] }
interface SectionTable    { type: 'table';    id?: string; title: string; headers: string[]; rows: string[][] }
/** BEV-297：loop = 链末回环说明（循环因果），可选。 */
interface SectionTimeline { type: 'timeline'; id?: string; title: string; items: { time: string; label: string }[]; loop?: string }
interface SectionQuote    { type: 'quote';    id?: string; title: string; body: string; source?: string }
/** 节点内积木（按 type 可辨识联合）：文本 / 清单 / 对比表 / 时间线 / 引用 */
export type Section = SectionText | SectionList | SectionTable | SectionTimeline | SectionQuote;

/** BEV-294 / PR3：子级可用的版式（4 具名 + points 默认）。生成/编辑侧共用；遗留版式不在此列。 */
export type SubLayout = 'points' | 'chain' | 'contrast' | 'metric' | 'unit';

/** BEV-294 / PR6：节点内容来源记账（存 detail_json，零迁移）。缺省视为 'ai'（存量卡不回填）。
 *  'user' = 用户手加（无原文出处，「看原文」不可用）；'user-edited' = AI 生成但用户改过文字。 */
export type NodeOrigin = 'ai' | 'user' | 'user-edited';

/**
 * BEV-285 阶段2 / BEV-294 PR3：要点下挂的内联子卡条目。
 * PR3 起支持递归：新字段全部可选 → 旧 JSON（仅 label/slot）原样可读，零迁移。
 * 深度纪律：板块(node)=第1层，子卡 items=第2层，items.children=第3层（渲染折 pill），不再更深。
 */
export interface SubCardItem {
  label: string;
  slot: string | null;
  /** 该条目自己的版式；缺省 = 默认要点列表。链路不套链路、叶子内无版式（写入侧已校验）。 */
  layout?: SubLayout | null;
  /** 递归子级（相对卡面为第 3 层，渲染折叠成 pill）。 */
  children?: SubCardItem[];
  /** metric 条目的数值字符串（如 "32.8%"）。 */
  value?: string | null;
  /** 叶子版式内部角色：lhead/left/rhead/right（对比）、term/en/def（单元）。 */
  role?: string | null;
  /** BEV-294：chain 子级的回环说明（循环因果）。仅 layout='chain' 的条目可能有。 */
  loop?: string | null;
  /** BEV-294 / PR6：条目来源记账。缺省 = 'ai'。 */
  origin?: NodeOrigin | null;
}
export interface NodeSubCard {
  /** 子卡版式（与顶层同一套 archetype） */
  archetype: CanvasArchetype;
  /** 子卡小标题 */
  title: string;
  items: SubCardItem[];
  /** BEV-294：chain 子卡的回环说明（循环因果）。仅 archetype='chain' 可能有。 */
  loop?: string | null;
}

/** 节点结构化详情（存 canvas_nodes.detail_json）；CanvasNode.detail 为 null 时表示迁移前旧节点 */
export interface NodeDetail {
  role: NodeRole;
  summary: string;
  sections: Section[];
  /** 仅要点式/链路式的要点可带；某条要点本身又是一组细化时挂在此处。无则省略。 */
  subCard?: NodeSubCard | null;
  /** BEV-294 / PR6：节点来源记账。缺省 = 'ai'；'user' 手加节点无原文出处。 */
  origin?: NodeOrigin;
}

/** 5 种关系类型枚举（C1 提取 / C3 手动连线共用） */
export const REL_TYPES: RelationshipType[] = ['caused_by', 'composed_of', 'contrasts_with', 'supports', 'addresses'];
/** 关系类型 → 中文短描述（relationship_label 兜底 / 回退选择器展示） */
export const REL_LABEL_CN: Record<RelationshipType, string> = {
  caused_by: '导致',
  composed_of: '组成',
  contrasts_with: '对比',
  supports: '支撑',
  addresses: '解决',
};

/**
 * 结论卡版式（BEV-285）：null = 旧图簇（无版式，走旧图渲染）；非空 = 新结论卡，决定渲染器与排布。
 * BEV-297：'card' = 统一卡片模型哨兵（结论+摘要+积木，成员节点渲 CanvasNode）——过渡期判别用，
 * 存量迁移完成后停写；其余 7 值为 archetype 体系遗留（不再生成，存量照常渲染）。
 */
export type CanvasArchetype =
  | 'card'
  | 'points' | 'chain' | 'contrast' | 'unit' | 'problem_solution' | 'metric' | 'hierarchy';

export interface CanvasCluster {
  id: string;
  /** 锚点（多态）：book 锚簇填 bookId，project 锚簇（综合区）填 projectId，恰好一个非空 */
  bookId: string | null;
  projectId: string | null;
  /**
   * 来源书（BEV-207·来源固化）：这次提炼实际来自哪本书。与锚点正交——project 锚簇 bookId 为空，
   * 但 sourceBookId 仍指向产出它的书，供跨书合并卡显示「来自《书名》」。追不到（源对话已删）则为 null。
   * 用户框选自建簇无单一来源书，置 null。
   */
  sourceBookId: string | null;
  sourceMessageId: string | null;
  sourceQuote: string | null;
  /** 簇主题（BEV-152）：AI 提炼填 / 用户手填；null = 未命名 */
  title: string | null;
  /** 结论卡一句话结论（BEV-285 阶段0）；null = 旧图簇 / 尚未生成 */
  headline?: string | null;
  /** 结论卡版式（BEV-285 阶段0）；null = 旧图簇（渲染层据此走旧图渲染） */
  archetype?: CanvasArchetype | null;
  /** 簇来源（BEV-152）：'ai' 提炼簇 / 'user' 框选自建簇 */
  clusterSource: EntitySource;
  /** 父簇（BEV-259 / BEV-260 多级簇）：null = 一级簇；level 由深度派生、不落库。
   *  指向已删簇视为悬空，建树时按一级处理（容错）。 */
  parentClusterId: string | null;
  /** 所属岛（BEV-271 / BEV-272 群岛模型）：null = 未分组（新簇默认）；自动分组分配、可拖改。
   *  仅对顶层主题簇（parentClusterId=null）有意义；子簇随父簇所属岛，不单独落 island_id。
   *  指向已删岛视为悬空，渲染层按未分组处理（容错）。 */
  islandId: string | null;
  positionX: number;
  positionY: number;
  positionLocked: boolean;
  /** 岛模式结论卡折叠态：false=折叠（仅结论）/ true=展开（铺开全部要点）。缺省视为折叠。 */
  cardExpanded?: boolean;
  /** BEV-294：整卡 chain 版式的回环说明（循环因果）；仅 archetype='chain' 可能非空。 */
  loopNote?: string | null;
  /** BEV-295：headline/title 被用户编辑过（节点级另有 node_source/origin）。same_as 整合重写据此保护。 */
  userEdited?: boolean;
  /** BEV-295：岛内显式排序（parallel 插目标簇下方）；null = 回退 createdAt 旧序。 */
  sortKey?: number | null;
  /** BEV-305：树折叠态（岛内多级簇）；true=折叠、false=展开；仅顶层簇有子簇时有意义。 */
  collapsed?: boolean;
  createdAt: number;
}

/**
 * 岛（BEV-271 / BEV-272 群岛模型）：主题簇之上的语义分组层（单层、不嵌套）。
 * 锚点与簇同口径：book 锚岛填 bookId，project 锚岛填 projectId，恰好一个非空。
 * title 为岛名（LLM 起草 / 用户可改）；position_* 供 P4 拖岛 / pin 落库。
 */
export interface CanvasIsland {
  id: string;
  bookId: string | null;
  projectId: string | null;
  title: string | null; // BEV-337：null = 未命名新岛，待用户命名
  /** 标题是否用户手改（BEV-277 / T1）：true → 自动命名逻辑永不覆盖；false → 自动名，可被并列升级。 */
  titleLocked: boolean;
  positionX: number;
  positionY: number;
  positionLocked: boolean;
  createdAt: number;
}

/** 节点类型（BEV-190）：'concept' = 概念/知识节点（现状全部）；'content' = 内容节点（指向一本书，双击打开阅读） */
export type CanvasNodeType = 'concept' | 'content';

export interface CanvasNode {
  id: string;
  /** 锚点（多态）：book 锚节点填 bookId，project 锚节点（归纳）填 projectId，恰好一个非空 */
  bookId: string | null;
  projectId: string | null;
  /** 节点类型（BEV-190）：缺省视为 'concept'；'content' 节点不入簇、不框选、不连线 */
  nodeType?: CanvasNodeType;
  /** 内容节点指向的书（仅 nodeType='content' 时有值） */
  contentBookId?: string | null;
  clusterId: string | null;
  label: string;
  /** 富节点结构化详情；null = 迁移前旧节点（渲染层回退小标签）*/
  detail: NodeDetail | null;
  /** 结论卡：要点在版式中的槽位（BEV-285 阶段0），如 'left'/'right'/'hub'/'step'；null = 旧节点 / 无槽位 */
  slot?: string | null;
  /** 结论卡：要点在卡内的阅读顺序（BEV-285 阶段0）；null = 旧节点 */
  orderIndex?: number | null;
  /** 节点来源（BEV-152）：'ai' 提炼 / 'user' 用户手动创建或修改；用于重新提炼覆盖前侦测 */
  nodeSource: EntitySource;
  /** 派生溯源（BEV-172 / A-4）：project 锚副本指向被 fork 的原引用节点 id；null = 非派生副本 */
  derivedFromNodeId: string | null;
  /** 出生批次（BEV-202 / 去重①）：哪次提炼出生 = 所属簇 id。删除/覆盖据此切分，与簇容器解耦；非提炼节点（如 content）为 null */
  birthBatchId?: string | null;
  /** 软合并组（BEV-202）：同组节点渲染为一张卡，null = 独立未合并；解散组 = 清空此字段，随时可拆 */
  mergeGroupId?: string | null;
  /** 合并组「代表（主）」标记（BEV-202）：组内恰一张为 true；可改主 */
  mergeIsPrimary?: boolean;
  /** 接地状态（BEV-173 / A-5，读时派生）：仅 project 镜头下有来源映射的研究节点才标；其余 undefined */
  grounding?: Grounding;
  positionX: number;
  positionY: number;
  positionLocked: boolean;
  createdAt: number;
}

export interface CanvasEdge {
  id: string;
  /** 锚点（多态）：book 内边填 bookId，跨书/含 project 端点的边锚 projectId，恰好一个非空 */
  bookId: string | null;
  projectId: string | null;
  /** 端点 id：节点 id 或簇 id，由对应 kind 决定（列名沿用历史的 *NodeId） */
  sourceNodeId: string;
  targetNodeId: string;
  /** 端点类型（BEV-152）：默认 'node'；'cluster' 时上面的 id 为簇 id */
  sourceKind: EndpointKind;
  targetKind: EndpointKind;
  /** 锚定边（BEV-213）：连线贴在两端节点的哪条边（'top'|'right'|'bottom'|'left'）。
   *  null = 老边/未锚定 → 渲染回退 React Flow 默认（自动接最近把手）。 */
  sourceHandle: string | null;
  targetHandle: string | null;
  relationshipLabel: string | null;
  relationshipType: RelationshipType | null;
  evidenceQuote: string | null;
  edgeSource: EdgeSource;
  createdAt: number;
}

export interface CanvasData {
  clusters: CanvasCluster[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

// ── 行 → 领域对象映射 ──────────────────────────────────────────────────────────

interface ClusterRow {
  id: string; book_id: string | null; project_id: string | null;
  source_book_id: string | null;
  source_message_id: string | null; source_quote: string | null;
  title: string | null; cluster_source: string | null;
  headline: string | null; archetype: string | null;
  parent_cluster_id: string | null;
  island_id: string | null;
  card_expanded: number | null;
  user_edited: number | null;
  sort_key: number | null;
  loop_note: string | null;
  collapsed: number | null;
  position_x: number; position_y: number; position_locked: number; created_at: number;
}
interface NodeRow {
  id: string; book_id: string | null; project_id: string | null; cluster_id: string | null; label: string;
  detail_json: string | null; node_source: string | null; derived_from_node_id: string | null;
  slot: string | null; order_index: number | null;
  node_type: string | null; content_book_id: string | null;
  birth_batch_id: string | null; merge_group_id: string | null; merge_is_primary: number;
  position_x: number; position_y: number; position_locked: number; created_at: number;
}
interface EdgeRow {
  id: string; book_id: string | null; project_id: string | null;
  source_node_id: string; target_node_id: string;
  source_kind: string | null; target_kind: string | null;
  source_handle: string | null; target_handle: string | null;
  relationship_label: string | null; relationship_type: string | null;
  evidence_quote: string | null; edge_source: string; created_at: number;
}

interface IslandRow {
  id: string; book_id: string | null; project_id: string | null;
  title: string | null; title_locked: number;
  position_x: number; position_y: number; position_locked: number; created_at: number;
}

// 来源/端点 kind 的容错收敛：旧值或脏值一律回落到安全默认（'ai' / 'node'）
const toEntitySource = (v: string | null): EntitySource => (v === 'user' ? 'user' : 'ai');
const toEndpointKind = (v: string | null): EndpointKind => (v === 'cluster' ? 'cluster' : 'node');

const toCluster = (r: ClusterRow): CanvasCluster => ({
  id: r.id, bookId: r.book_id, projectId: r.project_id,
  sourceBookId: r.source_book_id,
  sourceMessageId: r.source_message_id, sourceQuote: r.source_quote,
  title: r.title, clusterSource: toEntitySource(r.cluster_source),
  headline: r.headline ?? null, archetype: (r.archetype as CanvasArchetype | null) ?? null,
  parentClusterId: r.parent_cluster_id,
  islandId: r.island_id,
  cardExpanded: !!r.card_expanded,
  loopNote: r.loop_note ?? null,
  userEdited: !!r.user_edited,
  sortKey: r.sort_key ?? null,
  collapsed: !!r.collapsed,
  positionX: r.position_x, positionY: r.position_y, positionLocked: !!r.position_locked, createdAt: r.created_at,
});
const toIsland = (r: IslandRow): CanvasIsland => ({
  id: r.id, bookId: r.book_id, projectId: r.project_id,
  title: r.title ?? '', titleLocked: !!r.title_locked,
  positionX: r.position_x, positionY: r.position_y, positionLocked: !!r.position_locked, createdAt: r.created_at,
});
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

const toNode = (r: NodeRow): CanvasNode => ({
  id: r.id, bookId: r.book_id, projectId: r.project_id, clusterId: r.cluster_id, label: r.label,
  detail: parseNodeDetail(r.detail_json), nodeSource: toEntitySource(r.node_source),
  derivedFromNodeId: r.derived_from_node_id,
  // BEV-190：脏值/旧行回落 'concept'，content 节点必须带 content_book_id 才算数
  nodeType: r.node_type === 'content' && r.content_book_id ? 'content' : 'concept',
  contentBookId: r.content_book_id,
  birthBatchId: r.birth_batch_id, mergeGroupId: r.merge_group_id, mergeIsPrimary: !!r.merge_is_primary,
  slot: r.slot ?? null, orderIndex: r.order_index ?? null,
  positionX: r.position_x, positionY: r.position_y, positionLocked: !!r.position_locked, createdAt: r.created_at,
});
const toEdge = (r: EdgeRow): CanvasEdge => ({
  id: r.id, bookId: r.book_id, projectId: r.project_id, sourceNodeId: r.source_node_id, targetNodeId: r.target_node_id,
  sourceKind: toEndpointKind(r.source_kind), targetKind: toEndpointKind(r.target_kind),
  sourceHandle: r.source_handle, targetHandle: r.target_handle,
  relationshipLabel: r.relationship_label, relationshipType: (r.relationship_type as RelationshipType | null),
  evidenceQuote: r.evidence_quote, edgeSource: (r.edge_source as EdgeSource), createdAt: r.created_at,
});

// ── 读取 ──────────────────────────────────────────────────────────────────────

const EMPTY_CANVAS: CanvasData = { clusters: [], nodes: [], edges: [] };

/**
 * 行 → 领域对象装配 + 边端点降级（G2/难点4）。
 * 入参 row 已按范围 + `is_deleted=0` 过滤；这里做映射，并丢弃「端点已不可见」的边
 * （端点节点/簇被软删或不在本范围 → 该边渲染层隐藏、不返回；端点恢复后重查自动回显）。
 * 单一装配点，book / project 两个镜头共用，保证降级语义一致。
 */
function assembleCanvas(cRows: ClusterRow[], nRows: NodeRow[], eRows: EdgeRow[]): CanvasData {
  const clusters = cRows.map(toCluster);
  const nodes = nRows.map(toNode);
  const edges = eRows.map(toEdge);
  const liveNodeIds = new Set(nodes.map(n => n.id));
  const liveClusterIds = new Set(clusters.map(c => c.id));
  // 内容节点按设计「不连线」（无 Handle）；任何端点指向内容节点的边都是脏数据 → 丢弃，
  // 否则 React Flow 找不到连接点而反复报 #008（历史误连边止血 + 不变量守护）。
  const contentNodeIds = new Set(nodes.filter(n => n.nodeType === 'content').map(n => n.id));
  const visible = (kind: EndpointKind, id: string) =>
    kind === 'cluster' ? liveClusterIds.has(id) : liveNodeIds.has(id);
  const touchesContent = (kind: EndpointKind, id: string) => kind === 'node' && contentNodeIds.has(id);
  const keptEdges = edges.filter(
    e =>
      visible(e.sourceKind, e.sourceNodeId) &&
      visible(e.targetKind, e.targetNodeId) &&
      !touchesContent(e.sourceKind, e.sourceNodeId) &&
      !touchesContent(e.targetKind, e.targetNodeId),
  );
  return { clusters, nodes, edges: keptEdges };
}

/** book 镜头：单书画布（现状）。三表按 book_id + is_deleted=0 取，坐标用各自 position 列。 */
async function loadBookScope(db: DbLike, bookId: string): Promise<CanvasData> {
  const [clusters, nodes, edges] = await Promise.all([
    db.select<ClusterRow[]>('SELECT * FROM canvas_clusters WHERE book_id = ? AND is_deleted = 0 ORDER BY created_at', [bookId]),
    db.select<NodeRow[]>('SELECT * FROM canvas_nodes WHERE book_id = ? AND is_deleted = 0 ORDER BY created_at', [bookId]),
    db.select<EdgeRow[]>('SELECT * FROM canvas_edges WHERE book_id = ? AND is_deleted = 0 ORDER BY created_at', [bookId]),
  ]);
  return assembleCanvas(clusters, nodes, edges);
}

/**
 * 载入某个范围的画布。book 镜头 = 单书；project 镜头 = 项目全景（成员书 live ∪ 项目归纳）。
 * 失败统一吞掉返回空画布（与历史 loadCanvas 行为一致，不让读失败炸 UI）。
 */
export async function loadScope(scope: CanvasScope): Promise<CanvasData> {
  if (!isTauri()) return EMPTY_CANVAS;
  try {
    const db = await getDb();
    return scope.kind === 'book'
      ? await loadBookScope(db, scope.id)
      : await loadProjectScope(db, scope.id);
  } catch (e) {
    console.warn('[canvas] 读取画布失败:', e);
    return EMPTY_CANVAS;
  }
}

/** 单书入口薄封装（向后兼容）：现有消费方仍可传 bookId，内部走 book 镜头。 */
export async function loadCanvas(bookId: string): Promise<CanvasData> {
  return loadScope({ kind: 'book', id: bookId });
}

/**
 * 取镜头标题（BEV-251 主题根节点名）：
 * - project 镜头 → 项目名（projects.name）
 * - book 镜头 → 该书所属主题名（books.topic_id → topics.name）；未归类则回退书名（books.title）
 * 取不到一律回退空串（调用方再兜底）。
 */
export async function getScopeTitle(scope: CanvasScope): Promise<string> {
  if (!isTauri()) return '';
  try {
    const db = await getDb();
    if (scope.kind === 'project') {
      const rows = await db.select<Array<{ name: string }>>('SELECT name FROM projects WHERE id = ?', [scope.id]);
      return rows[0]?.name ?? '';
    }
    const rows = await db.select<Array<{ name: string | null; title: string }>>(
      'SELECT t.name AS name, b.title AS title FROM books b LEFT JOIN topics t ON t.id = b.topic_id WHERE b.id = ?',
      [scope.id],
    );
    return rows[0]?.name ?? rows[0]?.title ?? '';
  } catch (e) {
    console.warn('[canvas] 取镜头标题失败:', e);
    return '';
  }
}

/** 按 id 批量载入 live 节点（去重引擎 BEV-203 用）：含 detail / 出生批次 / 合并字段。 */
export async function loadNodesByIds(ids: string[]): Promise<CanvasNode[]> {
  if (!isTauri() || ids.length === 0) return [];
  const db = await getDb();
  const ph = ids.map(() => '?').join(',');
  const rows = await db.select<NodeRow[]>(
    `SELECT * FROM canvas_nodes WHERE id IN (${ph}) AND is_deleted = 0`, ids,
  );
  return rows.map(toNode);
}

/** 载入某个簇的全部 live 概念节点（BEV-261 簇级去重·局部去重池；排除内容节点）。 */
export async function loadClusterNodes(clusterId: string): Promise<CanvasNode[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<NodeRow[]>(
    `SELECT * FROM canvas_nodes WHERE cluster_id = ? AND is_deleted = 0 AND node_type != 'content'`, [clusterId],
  );
  return rows.map(toNode);
}

/**
 * 载入某范围下「已应用合并」的副卡重复积木下标（BEV-204 融合渲染用）：
 * new_node_id（副卡）→ 与主重复的积木下标数组。来自 canvas_merge_suggestions 里 status='applied' 的行。
 */
export async function loadMergeDupBlocks(scope: CanvasScope): Promise<Record<string, number[]>> {
  if (!isTauri()) return {};
  const db = await getDb();
  const col = SCOPE_COL[scope.kind]; // 运行时白名单映射，见 SCOPE_COL
  const rows = await db.select<Array<{ new_node_id: string; dup_blocks: string | null }>>(
    `SELECT new_node_id, dup_blocks FROM canvas_merge_suggestions WHERE status = 'applied' AND ${col} = ?`,
    [scope.id],
  );
  const out: Record<string, number[]> = {};
  for (const r of rows) {
    if (!r.dup_blocks) continue;
    try {
      const arr = JSON.parse(r.dup_blocks);
      if (Array.isArray(arr)) out[r.new_node_id] = arr.filter((x): x is number => Number.isInteger(x));
    } catch { /* 脏数据忽略 */ }
  }
  return out;
}

// ── 合并建议生命周期（BEV-204-B：待确认评审 / 撤销）────────────────────────────────
/** 待处理的合并建议（含两端节点，供评审面 / 侧面标记渲染） */
export interface MergeSuggestion {
  id: string;
  verdict: 'duplicate' | 'facet';
  action: 'confirm_merge' | 'mark';
  /** 主 / 已有 */
  existing: CanvasNode;
  /** 副 / 新 */
  candidate: CanvasNode;
  /** 副卡中与主重复的积木下标（合并后融合用） */
  dupBlocks: number[];
}

/** 载入某范围下 status='pending' 的合并建议（端点已删的陈旧建议跳过）。 */
export async function loadPendingSuggestions(scope: CanvasScope): Promise<MergeSuggestion[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const col = SCOPE_COL[scope.kind]; // 运行时白名单映射，见 SCOPE_COL
  const rows = await db.select<Array<{ id: string; existing_node_id: string; new_node_id: string; verdict: string; action: string; dup_blocks: string | null }>>(
    `SELECT id, existing_node_id, new_node_id, verdict, action, dup_blocks
       FROM canvas_merge_suggestions WHERE status = 'pending' AND ${col} = ? ORDER BY created_at`,
    [scope.id],
  );
  if (rows.length === 0) return [];
  const ids = [...new Set(rows.flatMap(r => [r.existing_node_id, r.new_node_id]))];
  const byId = new Map((await loadNodesByIds(ids)).map(n => [n.id, n]));
  const out: MergeSuggestion[] = [];
  for (const r of rows) {
    const existing = byId.get(r.existing_node_id);
    const candidate = byId.get(r.new_node_id);
    if (!existing || !candidate) continue; // 端点已删 → 陈旧建议，跳过
    let dupBlocks: number[] = [];
    try { const a = JSON.parse(r.dup_blocks ?? '[]'); if (Array.isArray(a)) dupBlocks = a.filter((x): x is number => Number.isInteger(x)); } catch { /* 忽略 */ }
    out.push({
      id: r.id,
      verdict: r.verdict === 'facet' ? 'facet' : 'duplicate',
      action: r.action === 'mark' ? 'mark' : 'confirm_merge',
      existing, candidate, dupBlocks,
    });
  }
  return out;
}

/** 应用一条「确认合并」建议：软合并两节点 + 把建议标为 applied（记落定的组）。 */
export async function applyMergeSuggestion(suggestionId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const [row] = await db.select<Array<{ existing_node_id: string; new_node_id: string }>>(
    `SELECT existing_node_id, new_node_id FROM canvas_merge_suggestions WHERE id = ?`, [suggestionId],
  );
  if (!row) return;
  const groupId = await mergeNodes(row.existing_node_id, [row.new_node_id]);
  await execWithRetry(db, `UPDATE canvas_merge_suggestions SET status = 'applied', merge_group_id = ? WHERE id = ?`, [groupId, suggestionId]);
}

/** 忽略一条建议（保持独立 / 侧面标记知道了）：标为 dismissed，不动节点。 */
export async function dismissSuggestion(suggestionId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_merge_suggestions SET status = 'dismissed' WHERE id = ?`, [suggestionId]);
}

/** 撤销一次静默合并：把副卡拆出其合并组 + 把该 auto_merged 建议标为 dismissed。 */
export async function undoAutoMerge(suggestionId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const [row] = await db.select<Array<{ new_node_id: string }>>(
    `SELECT new_node_id FROM canvas_merge_suggestions WHERE id = ?`, [suggestionId],
  );
  if (!row) return;
  await unmergeNode(row.new_node_id);
  await execWithRetry(db, `UPDATE canvas_merge_suggestions SET status = 'dismissed' WHERE id = ?`, [suggestionId]);
}

// ── 删批次的「降级保留」影响（BEV-205）────────────────────────────────────────────
export interface ClusterMergeImpact {
  /** 删本簇（批次）后会**降级保留**的合并卡标题：这些卡还来自别的批次，不会整张消失（只移除本批这份）。 */
  survivingLabels: string[];
}

/**
 * 删一个批次（簇）前算「降级保留」影响：本簇里挂在合并组、且该组**还有别批次 live 成员**的，
 * 删后那张合并卡会保留（×N 减一）。返回这些存活卡的代表标题，供删前提示 / 删后 toast。
 */
export async function getClusterMergeImpact(clusterId: string): Promise<ClusterMergeImpact> {
  if (!isTauri()) return { survivingLabels: [] };
  const db = await getDb();
  const groups = await db.select<Array<{ merge_group_id: string }>>(
    `SELECT DISTINCT merge_group_id FROM canvas_nodes
       WHERE cluster_id = ? AND merge_group_id IS NOT NULL AND is_deleted = 0`,
    [clusterId],
  );
  const survivingLabels: string[] = [];
  for (const g of groups) {
    // 该组里不属于本簇的 live 成员（删本簇后仍存活）→ 取代表（主优先、其次最早）标题
    const survivors = await db.select<Array<{ label: string }>>(
      `SELECT label FROM canvas_nodes
         WHERE merge_group_id = ? AND is_deleted = 0 AND (cluster_id IS NULL OR cluster_id <> ?)
         ORDER BY merge_is_primary DESC, created_at`,
      [g.merge_group_id, clusterId],
    );
    if (survivors.length > 0) survivingLabels.push(survivors[0].label);
  }
  return { survivingLabels };
}

interface LayoutRow { target_kind: string; target_id: string; x: number; y: number; locked: number }

/**
 * project 镜头：项目全景 = 成员书 live 节点 ∪ project 锚节点（归纳），减去本项目 override 的原节点。
 * 坐标（难点2 读侧）：project 镜头取自 `canvas_layout`（绝对坐标）覆盖到内存对象；无 layout 行的
 * 留原列坐标（未来项目 UI 自动摆放，登记技术债）。边端点降级由 assembleCanvas 统一处理。
 * override 空安全：`original_node_id` 为主键非空，空表时 `NOT IN` 不会全落空（A-4 只填数据、不改本查询）。
 */
async function loadProjectScope(db: DbLike, projectId: string): Promise<CanvasData> {
  // BEV-242（统一画布模型 · 去并入）：全景 = project 锚产出 ∪ 所有成员书的 book 锚节点/簇（减本项目 override）。
  //   可见性闸门 = project_books（成员即可见）：去掉 BEV-230「并入」选择性闸门——成员书的概念节点/簇
  //   恒进主题画布（散书 = 单成员主题同此一套，节点天然同处一张画布）。
  //   project 锚（书卡 node_type='content'、跨书归纳、手建、派生副本）恒含，不受成员关系约束。
  //   旧 project_included_books / v23 project_node_inclusions 闸门作废（表暂留、不再读）；移除书靠 project_books。
  //   边：随可见节点（book 锚边按成员书取，跨书关系边 project 锚恒含），端点不在可见集的由 assembleCanvas 统一降级隐藏。
  const includedBooksSub = '(SELECT book_id FROM project_books WHERE project_id = ?)';
  const includedNodeFilter = `(project_id = ? OR book_id IN ${includedBooksSub})`;
  const includedClusterFilter = `(project_id = ? OR book_id IN ${includedBooksSub})`;
  const edgeMemberFilter = `(project_id = ? OR book_id IN ${includedBooksSub})`;
  const [cRows, nRows, eRows, layoutRows] = await Promise.all([
    db.select<ClusterRow[]>(
      `SELECT * FROM canvas_clusters WHERE is_deleted = 0 AND ${includedClusterFilter} ORDER BY created_at`,
      [projectId, projectId],
    ),
    db.select<NodeRow[]>(
      `SELECT * FROM canvas_nodes WHERE is_deleted = 0 AND ${includedNodeFilter}
         AND id NOT IN (SELECT original_node_id FROM project_node_overrides WHERE project_id = ?)
       ORDER BY created_at`,
      [projectId, projectId, projectId],
    ),
    db.select<EdgeRow[]>(
      `SELECT * FROM canvas_edges WHERE is_deleted = 0 AND ${edgeMemberFilter} ORDER BY created_at`,
      [projectId, projectId],
    ),
    db.select<LayoutRow[]>(
      `SELECT target_kind, target_id, x, y, locked FROM canvas_layout WHERE scope_kind = 'project' AND scope_id = ?`,
      [projectId],
    ),
  ]);
  const data = assembleCanvas(cRows, nRows, eRows);
  const layout = new Map(layoutRows.map(l => [`${l.target_kind}:${l.target_id}`, l]));
  const overlay = <T extends { id: string; positionX: number; positionY: number; positionLocked: boolean }>(
    items: T[], kind: 'node' | 'cluster',
  ): T[] => items.map(it => {
    const l = layout.get(`${kind}:${it.id}`);
    return l ? { ...it, positionX: l.x, positionY: l.y, positionLocked: !!l.locked } : it;
  });
  const grounding = await computeGrounding(db, projectId, data.nodes);
  const nodes = overlay(data.nodes, 'node').map(n => {
    const g = grounding.get(n.id);
    return g ? { ...n, grounding: g } : n;
  });
  return { clusters: overlay(data.clusters, 'cluster'), nodes, edges: data.edges };
}

/**
 * 接地判定（A-5，读时派生）：对 project 锚研究节点，按其来源书是否仍是项目 live 成员，
 * 标 grounded / partial / ungrounded。两类来源映射：
 *   - fork 派生副本 → `derived_from_node_id` 指向的原节点的 `book_id`（单源）。
 *   - 多源归纳 → `synthesis_sources` 行（现表空 → 暂不触发，等 D/E 写入后自动生效）。
 * 无来源映射的节点不返回（视为 grounded）。仅返回需标注的节点 id → 状态。
 */
async function computeGrounding(
  db: DbLike, projectId: string, nodes: CanvasNode[],
): Promise<Map<string, Grounding>> {
  const result = new Map<string, Grounding>();
  const projNodes = nodes.filter(n => n.projectId != null);
  if (projNodes.length === 0) return result;

  const memberRows = await db.select<Array<{ book_id: string }>>(
    'SELECT book_id FROM project_books WHERE project_id = ?', [projectId],
  );
  const memberBooks = new Set(memberRows.map(r => r.book_id));

  // fork 副本：查原节点的 book_id 与软删态
  const derivedIds = projNodes.map(n => n.derivedFromNodeId).filter((x): x is string => !!x);
  const origByDerived = new Map<string, { bookId: string | null; isDeleted: number }>();
  if (derivedIds.length) {
    const ph = derivedIds.map(() => '?').join(',');
    const rows = await db.select<Array<{ id: string; book_id: string | null; is_deleted: number }>>(
      `SELECT id, book_id, is_deleted FROM canvas_nodes WHERE id IN (${ph})`, derivedIds,
    );
    for (const r of rows) origByDerived.set(r.id, { bookId: r.book_id, isDeleted: r.is_deleted });
  }

  // 多源归纳：synthesis_sources 行（按 synth 节点聚合来源书）
  const projIds = projNodes.map(n => n.id);
  const sourcesByNode = new Map<string, string[]>();
  {
    const ph = projIds.map(() => '?').join(',');
    const rows = await db.select<Array<{ synth_node_id: string; book_id: string }>>(
      `SELECT synth_node_id, book_id FROM synthesis_sources WHERE synth_node_id IN (${ph})`, projIds,
    );
    for (const r of rows) {
      const a = sourcesByNode.get(r.synth_node_id) ?? [];
      a.push(r.book_id);
      sourcesByNode.set(r.synth_node_id, a);
    }
  }

  for (const n of projNodes) {
    const srcs = sourcesByNode.get(n.id);
    if (srcs && srcs.length) {
      const live = srcs.filter(b => memberBooks.has(b)).length;
      result.set(n.id, live === 0 ? 'ungrounded' : live === srcs.length ? 'grounded' : 'partial');
    } else if (n.derivedFromNodeId) {
      const orig = origByDerived.get(n.derivedFromNodeId);
      const ok = !!orig && orig.bookId != null && orig.isDeleted === 0 && memberBooks.has(orig.bookId);
      result.set(n.id, ok ? 'grounded' : 'ungrounded');
    }
  }
  return result;
}

/** 某条 AI 消息是否已被提炼过（按钮初始态用） */
export async function isMessageExtracted(messageId: string): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    const db = await getDb();
    const rows = await db.select<{ id: string }[]>(
      'SELECT id FROM canvas_clusters WHERE source_message_id = ? LIMIT 1',
      [messageId],
    );
    return rows.length > 0;
  } catch (e) {
    console.warn('[canvas] 查询提炼状态失败:', e);
    return false;
  }
}

/**
 * BEV-165 P0：某条来源消息对应的簇里，是否含「用户手动添加 / 修改」的节点（node_source=user）。
 * 用于「重新提炼覆盖前确认」——重新提炼应用时会先删旧簇再写新簇，这些手动改动会被覆盖，
 * 故仅当存在手动改动时才弹确认窗。纯函数，输入内存中的 clusters/nodes（由 canvasStore 提供）。
 */
export function messageClusterHasUserEdits(
  clusters: CanvasCluster[],
  nodes: CanvasNode[],
  messageId: string,
): boolean {
  const clusterIds = new Set(
    clusters.filter(c => c.sourceMessageId === messageId).map(c => c.id),
  );
  if (clusterIds.size === 0) return false;
  return nodes.some(n => n.clusterId !== null && clusterIds.has(n.clusterId) && n.nodeSource === 'user');
}

// ── 写入 ──────────────────────────────────────────────────────────────────────

type DbLike = Awaited<ReturnType<typeof getDb>>;

/** 单条写入，遇到 "database is locked"(SQLITE_BUSY) 时短暂等待并重试 */
async function execWithRetry(
  db: DbLike,
  sql: string,
  params: unknown[],
  retries = 4,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await db.execute(sql, params);
      return;
    } catch (e) {
      const msg = String(e);
      if (attempt < retries && /database is locked|code:\s*5/i.test(msg)) {
        await new Promise(r => setTimeout(r, 150 * (attempt + 1)));
        continue;
      }
      // 多态锚点 CHECK 违例 → 转友好错误，不把裸 SQLite 报文抛到 UI（承接 A-1 spike 约束3 / G3）
      if (/CHECK constraint/i.test(msg)) {
        throw new Error('画布写入失败：节点 / 簇 / 边必须恰好属于一本书或一个项目（锚点非法）');
      }
      throw e;
    }
  }
}

/**
 * 锚点不变量（G3）：写入前断言「book / project 锚恰好一个非空」，把非法写入挡在 DB CHECK 之前、
 * 给出可定位的错误。book 路径（projectId=null）天然通过。
 */
function assertExactlyOneAnchor(bookId: string | null, projectId: string | null, what: string): void {
  const n = (bookId != null ? 1 : 0) + (projectId != null ? 1 : 0);
  if (n !== 1) {
    throw new Error(`画布写入失败：${what} 锚点非法（须恰好属于一本书或一个项目；bookId=${bookId}, projectId=${projectId}）`);
  }
}

/**
 * 写入一个簇及其节点、簇内边。
 * 顺序 execute（先簇后节点再边，满足外键依赖）。
 * 注：tauri-plugin-sql 走连接池，跨多次 execute 的手动 BEGIN/COMMIT 不可靠，故不用手动事务。
 * 写入量极小（1 簇 + ≤6 节点 + ≤6 边），与项目其他 service 的单条 execute 写法保持一致。
 * nodes / edges 的 id 已由调用方生成（edge 的 source/target 指向 nodes 的 id）。
 */
export async function insertCluster(
  cluster: CanvasCluster,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();

  assertExactlyOneAnchor(cluster.bookId, cluster.projectId, '簇');
  await execWithRetry(
    db,
    `INSERT INTO canvas_clusters
       (id, book_id, project_id, source_book_id, source_message_id, source_quote, title, cluster_source, headline, archetype, loop_note, parent_cluster_id, island_id, position_x, position_y, position_locked, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [cluster.id, cluster.bookId, cluster.projectId, cluster.sourceBookId, cluster.sourceMessageId, cluster.sourceQuote,
     cluster.title, cluster.clusterSource, cluster.headline ?? null, cluster.archetype ?? null, cluster.loopNote ?? null, cluster.parentClusterId,
     // island_id：新簇恒 null（待分组/落位后再挂岛）；撤销还原快照簇时携带原岛 id，岛仍在即复链回原岛
     //（岛已被空岛回收则链悬空，useIslandLayout 对悬空 island_id 安全降级为未分组，待重新分组时收编）。
     cluster.islandId ?? null,
     cluster.positionX, cluster.positionY, cluster.positionLocked ? 1 : 0, cluster.createdAt],
  );
  for (const n of nodes) {
    assertExactlyOneAnchor(n.bookId, n.projectId, '节点');
    await execWithRetry(
      db,
      `INSERT INTO canvas_nodes
         (id, book_id, project_id, cluster_id, birth_batch_id, label, detail_json, node_source, slot, order_index, position_x, position_y, position_locked, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [n.id, n.bookId, n.projectId, n.clusterId, cluster.id, n.label, serializeNodeDetail(n.detail), n.nodeSource,
       n.slot ?? null, n.orderIndex ?? null,
       n.positionX, n.positionY, n.positionLocked ? 1 : 0, n.createdAt],
    );
  }
  for (const e of edges) {
    await insertEdge(e, db);
  }
}

// ── 位置更新 / 删簇（C2-S2 BEV-123） ──────────────────────────────────────────

/** 更新簇主题标题（BEV-153：用户双击簇标题手改；空串存 null） */
export async function updateClusterTitle(clusterId: string, title: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const t = title.trim();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET title = ?, user_edited = 1 WHERE id = ?`,
    [t.length ? t : null, clusterId],
  );
}

/** BEV-294 / PR6：编辑结论卡一句话结论（headline）。空串置 null。 */
export async function updateClusterHeadline(clusterId: string, headline: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const h = headline.trim();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET headline = ?, user_edited = 1 WHERE id = ?`,
    [h.length ? h : null, clusterId],
  );
}

/**
 * since_last 总结边界：在给定消息 id 中，挑出「已作为某簇来源」（即已被总结/提炼过）的那些。
 * 直接查 DB —— 不依赖画布 store 是否已加载，规避「刚进画布 store 还空 → 误判全部未总结 → 又总结整段」。
 * 按消息 id 过滤而非按 scope，天然作用于当前对话、与锚点/镜头无关。
 */
export async function loadSummarizedMessageIds(messageIds: string[]): Promise<Set<string>> {
  if (!isTauri() || messageIds.length === 0) return new Set();
  const db = await getDb();
  const ph = messageIds.map(() => '?').join(',');
  const rows = await db.select<{ source_message_id: string }[]>(
    `SELECT DISTINCT source_message_id FROM canvas_clusters
      WHERE is_deleted = 0 AND source_message_id IS NOT NULL AND source_message_id IN (${ph})
     UNION
     SELECT DISTINCT m.message_id AS source_message_id
       FROM cluster_merged_sources m
       JOIN canvas_clusters c ON c.id = m.cluster_id AND c.is_deleted = 0
      WHERE m.message_id IN (${ph})`,
    [...messageIds, ...messageIds],
  );
  return new Set(rows.map(r => r.source_message_id));
}

/**
 * BEV-295：same_as 合并时把被删候选簇的来源消息转记到目标簇名下，保住 since_last 总结边界。
 * 幂等（主键去重）；目标簇删除时由 deleteCluster 显式清理。
 */
export async function recordMergedSourceMessage(clusterId: string, messageId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT OR IGNORE INTO cluster_merged_sources (cluster_id, message_id, created_at) VALUES (?, ?, ?)`,
    [clusterId, messageId, Date.now()],
  );
}

/**
 * BEV-295：整合重写落库（AI 路径专用）——更新卡面字段但【不置 user_edited】。
 * title/headline 传 undefined = 保留原值（目标簇被用户编辑过时的保护路径）。
 */
export async function updateClusterCardAuto(
  clusterId: string,
  card: { title?: string; headline?: string; archetype: CanvasArchetype; loopNote: string | null },
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const sets: string[] = ['archetype = ?', 'loop_note = ?'];
  const args: unknown[] = [card.archetype, card.loopNote];
  if (card.title !== undefined) { sets.push('title = ?'); args.push(card.title.trim() || null); }
  if (card.headline !== undefined) { sets.push('headline = ?'); args.push(card.headline.trim() || null); }
  args.push(clusterId);
  await execWithRetry(db, `UPDATE canvas_clusters SET ${sets.join(', ')} WHERE id = ?`, args);
}

/** BEV-295：岛内显式排序键（parallel 插目标簇下方）。null 回退 createdAt 旧序。 */
export async function updateClusterSortKey(clusterId: string, sortKey: number): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_clusters SET sort_key = ? WHERE id = ?`, [sortKey, clusterId]);
}

/** 结论卡折叠态落库（岛模式原地展开/收起）：true=展开 / false=折叠。 */
export async function updateClusterExpanded(clusterId: string, expanded: boolean): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET card_expanded = ? WHERE id = ?`,
    [expanded ? 1 : 0, clusterId],
  );
}

/** 树折叠态落库（岛内多级簇干支脉络）：true=折叠 / false=展开。 */
export async function updateClusterCollapsed(clusterId: string, collapsed: boolean): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET collapsed = ? WHERE id = ?`,
    [collapsed ? 1 : 0, clusterId],
  );
}

/** 改簇父簇（BEV-261 child_of / reparent）：落库。null = 一级簇。 */
export async function updateClusterParent(clusterId: string, parentId: string | null): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET parent_cluster_id = ? WHERE id = ?`,
    [parentId, clusterId],
  );
}

/** 更新簇整体位置（拖整簇 / 自动摆放落库） */
export async function updateClusterPosition(clusterId: string, x: number, y: number, locked = true): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET position_x = ?, position_y = ?, position_locked = ? WHERE id = ?`,
    [x, y, locked ? 1 : 0, clusterId],
  );
}

// ── 岛（BEV-271 / BEV-272 群岛模型） ──────────────────────────────────────────

/** 取某镜头下的全部岛（按 created_at 稳定排序）。非 Tauri → 空。 */
export async function loadIslands(scope: CanvasScope): Promise<CanvasIsland[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const col = SCOPE_COL[scope.kind]; // 运行时白名单映射，见 SCOPE_COL
  const rows = await db.select<IslandRow[]>(
    `SELECT * FROM canvas_islands WHERE ${col} = ? ORDER BY created_at`, [scope.id],
  );
  return rows.map(toIsland);
}

/** 写入一个岛（锚点恰一个非空，与簇同口径）。 */
export async function insertIsland(island: CanvasIsland): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  assertExactlyOneAnchor(island.bookId, island.projectId, '岛');
  await execWithRetry(
    db,
    `INSERT INTO canvas_islands
       (id, book_id, project_id, title, title_locked, position_x, position_y, position_locked, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [island.id, island.bookId, island.projectId, island.title, island.titleLocked ? 1 : 0,
     island.positionX, island.positionY, island.positionLocked ? 1 : 0, island.createdAt],
  );
}

/** 自动改岛名（兜底命名 / 并列升级为上位主题）：只改 title，不动 title_locked。 */
export async function setIslandTitleAuto(islandId: string, title: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_islands SET title = ? WHERE id = ?`, [title.trim(), islandId]);
}

/** 用户手改岛名：改 title 且置 title_locked=1，此后自动命名逻辑永不覆盖（BEV-277 / T4 接线）。 */
export async function renameIslandByUser(islandId: string, title: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db, `UPDATE canvas_islands SET title = ?, title_locked = 1 WHERE id = ?`, [title.trim(), islandId],
  );
}


/** 更新岛整体位置（拖岛 / pin 落库）。locked=true → buildIslandLayout 视为固定、不参与装箱。 */
export async function updateIslandPosition(islandId: string, x: number, y: number, locked = true): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_islands SET position_x = ?, position_y = ?, position_locked = ? WHERE id = ?`,
    [x, y, locked ? 1 : 0, islandId],
  );
}

/** 把簇分配到某岛（拖簇换岛 / 自动分组落库）。null = 移出岛（未分组）。 */
export async function assignClusterToIsland(clusterId: string, islandId: string | null): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_clusters SET island_id = ? WHERE id = ?`, [islandId, clusterId]);
}

/**
 * 为一个簇新建一个岛并把它挂进去（BEV-277：independent 落位 = 开新岛）。
 * 岛名先用传入的 name（一般是簇标题兜底），titleLocked=false（自动名，可被后续并列升级）。
 * 锚点取**镜头**（与 regroupIslands 同口径）——簇恒锚来源书（BEV-229），项目镜头下若按簇锚会建出
 * 书锚的岛、被 loadIslands(project) 漏掉而掉「未分组」。簇与岛靠 island_id 关联，锚点可不同。
 * 顺序写入（建岛 → 挂簇），同 deleteIsland 风格、非单事务。返回新岛。
 */
export async function createIslandForCluster(scope: CanvasScope, clusterId: string, name: string): Promise<CanvasIsland> {
  const island: CanvasIsland = {
    id: crypto.randomUUID(),
    bookId: scope.kind === 'book' ? scope.id : null,
    projectId: scope.kind === 'project' ? scope.id : null,
    title: name.trim(),
    titleLocked: false,
    positionX: 0,
    positionY: 0,
    positionLocked: false,
    createdAt: Date.now(),
  };
  await insertIsland(island);
  await assignClusterToIsland(clusterId, island.id);
  return island;
}

/** 删除单个岛（BEV-276「整理」保留 pin 岛时用）：先解绑其簇 island_id，再删岛行。 */
export async function deleteIsland(islandId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_clusters SET island_id = NULL WHERE island_id = ?`, [islandId]);
  await execWithRetry(db, `DELETE FROM canvas_islands WHERE id = ?`, [islandId]);
}

/**
 * 清空某镜头的全部岛（重新分组 / 「整理」前的台面清理）。
 * 先解绑本镜头簇的 island_id，再删岛行（硬删——P1 岛不承载不可再生数据，岛名重跑即得）。
 */
export async function clearIslands(scope: CanvasScope): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const col = SCOPE_COL[scope.kind]; // 运行时白名单映射，见 SCOPE_COL
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET island_id = NULL WHERE ${col} = ? AND is_deleted = 0`, [scope.id],
  );
  await execWithRetry(db, `DELETE FROM canvas_islands WHERE ${col} = ?`, [scope.id]);
}

/**
 * 清掉本镜头下「无任何存活成员簇」的空岛（0 簇空壳）。
 * 空岛只可能是历史遗留孤儿——删簇路径已在 deleteCluster 就地回收，但存量老图 / 早期竞态
 * 留下的空壳靠这里在加载时自愈。硬删（岛不承载不可再生数据）。
 *
 * 单条原子 DELETE（不先 SELECT 再删）：既省一次往返，又消掉「SELECT 出空岛→DELETE 之间被落位链
 * 挂上簇→仍按旧 id 删掉」的 TOCTOU 窗口。
 *
 * 关键：岛按镜头列（book/project）锚，但「岛↔簇」的从属只由 `cluster.island_id` 定义，与簇锚点无关——
 * 项目镜头下簇恒锚来源书（BEV-229，project_id 为 NULL）。故外层按 `${col}` 圈定本镜头的岛，
 * 内层子查询**不得**再按镜头列过滤簇（否则项目镜头下子查询恒空 → NOT IN 命中全部岛 → 误删非空岛）。
 */
export async function deleteEmptyIslands(scope: CanvasScope): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const col = SCOPE_COL[scope.kind]; // 运行时白名单映射，见 SCOPE_COL
  await execWithRetry(
    db,
    `DELETE FROM canvas_islands
      WHERE ${col} = ?
        AND title_locked = 0
        AND id NOT IN (
          SELECT island_id FROM canvas_clusters
           WHERE island_id IS NOT NULL AND is_deleted = 0
        )`,
    [scope.id],
  );
}

/**
 * 把节点改挂到某簇并落定簇内相对坐标（BEV-153 框选成簇 reparent）。
 * TODO(BEV-171 G3)：项目视图 authoring 落地后，此处需校验「节点锚 == 目标簇锚」，拒绝跨锚挂载。
 * M1 为单书 authoring（节点与簇恒同 book 锚），该不变量天然成立，故暂不加运行时查询（避开热路径开销）。
 */
export async function updateNodeCluster(nodeId: string, clusterId: string, x: number, y: number, locked = true): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_nodes SET cluster_id = ?, position_x = ?, position_y = ?, position_locked = ? WHERE id = ?`,
    [clusterId, x, y, locked ? 1 : 0, nodeId],
  );
}

/** 更新节点相对位置（拖单节点落库） */
export async function updateNodePosition(nodeId: string, x: number, y: number, locked = true): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_nodes SET position_x = ?, position_y = ?, position_locked = ? WHERE id = ?`,
    [x, y, locked ? 1 : 0, nodeId],
  );
}

/**
 * 范围化坐标写入（R2 / G4 / 难点2 写侧）：project 镜头的节点/簇坐标存进 `canvas_layout`（绝对坐标），
 * 不动节点/簇自带的 position 列（book 镜头坐标源，保持原义、零污染）。主键 upsert。
 * book 镜头不走这里——继续用 updateNodePosition / updateClusterPosition 写列。
 */
export async function upsertLayout(
  scope: CanvasScope, targetKind: EndpointKind, targetId: string, x: number, y: number, locked = true,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT INTO canvas_layout (scope_kind, scope_id, target_kind, target_id, x, y, locked)
       VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(scope_kind, scope_id, target_kind, target_id)
       DO UPDATE SET x = excluded.x, y = excluded.y, locked = excluded.locked`,
    [scope.kind, scope.id, targetKind, targetId, x, y, locked ? 1 : 0],
  );
}

// ── 节点增删改（BEV-153） ──────────────────────────────────────────────────────

/** 新建单个节点（工具栏「+节点」落游离节点 / 框选成簇前的用户节点） */
export async function insertNode(node: CanvasNode): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  assertExactlyOneAnchor(node.bookId, node.projectId, '节点');
  await execWithRetry(
    db,
    `INSERT INTO canvas_nodes
       (id, book_id, project_id, cluster_id, birth_batch_id, label, detail_json, node_source, slot, order_index, position_x, position_y, position_locked, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [node.id, node.bookId, node.projectId, node.clusterId, node.clusterId, node.label, serializeNodeDetail(node.detail),
     node.nodeSource, node.slot ?? null, node.orderIndex ?? null, node.positionX, node.positionY, node.positionLocked ? 1 : 0, node.createdAt],
  );
}

/** BEV-294 / PR6：批量改卡内板块的阅读顺序（编辑态插入同级后顺延）。 */
export async function updateNodeOrderIndexes(pairs: Array<{ id: string; orderIndex: number }>): Promise<void> {
  if (!isTauri() || pairs.length === 0) return;
  const db = await getDb();
  for (const p of pairs) {
    await execWithRetry(db, `UPDATE canvas_nodes SET order_index = ? WHERE id = ?`, [p.orderIndex, p.id]);
  }
}

/**
 * 内容节点 ensure（BEV-190 / 阶段一，验收修复后升级为「双向对账」）：
 * 进入主题画布时，让 live 内容节点与项目成员书严格一一对应——
 *  1. 成员书缺节点 → 补建；
 *  2. 节点指向的书不在成员名单（书被删除 / 删后重导致 id 更换 / 移出主题）→ 软删收走（幽灵节点）；
 *  3. 同一本书有多张卡（历史竞态产物）→ 只留最早一张，其余软删。
 * 摆位：新建的排成横排（y=-240，与概念簇区分开），positionLocked=1 不参与簇自动摆放；
 * 用户拖动后走现有 updateNodePosition 持久化。返回是否有变更（供调用方决定要不要重载画布）。
 */
export async function ensureContentNodes(
  projectId: string,
  books: Array<{ id: string; title: string }>,
): Promise<boolean> {
  if (!isTauri()) return false;
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; content_book_id: string }>>(
    `SELECT id, content_book_id FROM canvas_nodes
      WHERE project_id = ? AND node_type = 'content' AND is_deleted = 0 AND content_book_id IS NOT NULL
      ORDER BY created_at`,
    [projectId],
  );
  const memberIds = new Set(books.map(b => b.id));
  // 收走：幽灵（书不在成员名单）+ 重复（同书第二张起）
  const seen = new Set<string>();
  const staleIds: string[] = [];
  for (const r of rows) {
    if (!memberIds.has(r.content_book_id) || seen.has(r.content_book_id)) staleIds.push(r.id);
    else seen.add(r.content_book_id);
  }
  if (staleIds.length > 0) {
    const ph = staleIds.map(() => '?').join(',');
    await execWithRetry(db, `UPDATE canvas_nodes SET is_deleted = 1 WHERE id IN (${ph})`, staleIds);
  }
  // 补建缺的
  const missing = books.filter(b => !seen.has(b.id));
  const now = Date.now();
  let i = seen.size; // 接着保留下来的往右排，避免补建时叠在第一格
  for (const b of missing) {
    await execWithRetry(
      db,
      `INSERT INTO canvas_nodes
         (id, book_id, project_id, cluster_id, label, detail_json, node_source,
          node_type, content_book_id, position_x, position_y, position_locked, created_at)
       VALUES (?, NULL, ?, NULL, ?, NULL, 'user', 'content', ?, ?, ?, 1, ?)`,
      [crypto.randomUUID(), projectId, b.title, b.id, i * 210, -240, now],
    );
    i += 1;
  }
  return staleIds.length > 0 || missing.length > 0;
}

/**
 * 更新节点内容（属性面板改 标签 / 类型 / 摘要）。
 * 一旦用户改过，node_source 置 'user'——供「重新提炼覆盖前侦测用户节点」用（BEV-153）。
 */
export async function updateNode(nodeId: string, label: string, detail: NodeDetail | null): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_nodes SET label = ?, detail_json = ?, node_source = 'user' WHERE id = ?`,
    [label, serializeNodeDetail(detail), nodeId],
  );
}

/**
 * 删除单个节点：先删「以该节点为端点」的边（kind=node），再删节点本身。
 * 簇连线（kind=cluster）端点是簇 id，与节点删除无关、不受影响。
 */
export async function deleteNode(nodeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  // BEV-202：删前记下它所属的合并组，删后归一化（主被删 → 另立新主；剩 ≤1 张 → 整组解散）
  const grpRows = await db.select<Array<{ merge_group_id: string | null }>>(
    `SELECT merge_group_id FROM canvas_nodes WHERE id = ?`, [nodeId],
  );
  await execWithRetry(
    db,
    `DELETE FROM canvas_edges
       WHERE (source_kind = 'node' AND source_node_id = ?)
          OR (target_kind = 'node' AND target_node_id = ?)`,
    [nodeId, nodeId],
  );
  await execWithRetry(db, `DELETE FROM canvas_nodes WHERE id = ?`, [nodeId]);
  const groupId = grpRows[0]?.merge_group_id;
  if (groupId) await normalizeGroup(db, groupId);
}

/**
 * 删除整簇：连带删除簇内节点，以及以这些节点为端点的所有边（含跨簇边）。
 * 不依赖 FK 级联（tauri-plugin-sql 未必开启 PRAGMA foreign_keys），显式按
 * 边 → 节点 → 簇 顺序删除，保证无孤儿数据。
 */
export async function deleteCluster(clusterId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  // BEV-202：删前记下簇内节点牵涉的合并组（成员可能来自别的批次），删后归一化，保证别批次的
  // 存活成员不被孤立、组仍有主。跨批次「降级保留 + 提示」的完整体验是 BEV-205，建在此之上。
  const grpRows = await db.select<Array<{ merge_group_id: string }>>(
    `SELECT DISTINCT merge_group_id FROM canvas_nodes WHERE cluster_id = ? AND merge_group_id IS NOT NULL`,
    [clusterId],
  );
  // 空岛回收（尽力而为）：删前记下该簇所属岛（island_id 只落在顶层簇），删后若该岛再无存活成员则连岛一并删。
  // 否则删掉岛里最后一张卡会剩下永久「0 簇」空壳岛（重新提炼覆盖 / 手动删卡 / same_as 并入删候选皆走此处）。
  // 读失败 → islandId 留 null、跳过回收，绝不连累删簇本身（回收失败由 deleteEmptyIslands 加载时兜底）。
  let islandId: string | null = null;
  try {
    const islRows = await db.select<Array<{ island_id: string | null }>>(
      `SELECT island_id FROM canvas_clusters WHERE id = ?`, [clusterId],
    );
    islandId = islRows[0]?.island_id ?? null;
  } catch (e) {
    console.warn('[canvas] 读簇所属岛失败，跳过空岛回收:', e);
  }
  // 1) 清掉以簇内节点为端点的边（含跨簇节点边）
  await execWithRetry(
    db,
    `DELETE FROM canvas_edges
       WHERE (source_kind = 'node' AND source_node_id IN (SELECT id FROM canvas_nodes WHERE cluster_id = ?))
          OR (target_kind = 'node' AND target_node_id IN (SELECT id FROM canvas_nodes WHERE cluster_id = ?))`,
    [clusterId, clusterId],
  );
  // 2) BEV-154：清掉「以这个簇本身为端点」的簇连线
  await execWithRetry(
    db,
    `DELETE FROM canvas_edges
       WHERE (source_kind = 'cluster' AND source_node_id = ?)
          OR (target_kind = 'cluster' AND target_node_id = ?)`,
    [clusterId, clusterId],
  );
  await execWithRetry(db, `DELETE FROM canvas_nodes WHERE cluster_id = ?`, [clusterId]);
  // BEV-295：簇向量与合并来源转记不依赖 FK 级联，显式清理
  await execWithRetry(db, `DELETE FROM cluster_embeddings WHERE cluster_id = ?`, [clusterId]);
  await execWithRetry(db, `DELETE FROM cluster_merged_sources WHERE cluster_id = ?`, [clusterId]);
  await execWithRetry(db, `DELETE FROM canvas_clusters WHERE id = ?`, [clusterId]);
  for (const g of grpRows) await normalizeGroup(db, g.merge_group_id);
  // 该簇原属岛若再无存活成员 → 单条原子 DELETE 清空岛（NOT EXISTS 内联判空，省一次 SELECT + 天然原子）。
  // 尽力而为、失败不上抛：岛回收是二级操作，簇已删成功；不让它连累调用方（removeCluster）的内存更新，
  // 且残留空岛由 deleteEmptyIslands 加载时兜底。
  if (islandId) {
    try {
      await execWithRetry(
        db,
        `DELETE FROM canvas_islands
          WHERE id = ?
            AND NOT EXISTS (SELECT 1 FROM canvas_clusters WHERE island_id = ? AND is_deleted = 0)`,
        [islandId, islandId],
      );
    } catch (e) {
      console.warn('[canvas] 空岛回收失败（加载时会兜底）:', e);
    }
  }
}

// ── 软合并（BEV-200 / 去重①·数据层 BEV-202）──────────────────────────────────────
// 软合并 = 底层节点不销毁，同一 merge_group_id 的节点渲染为一张卡（折叠呈现在 BEV-204 渲染层做）。
// 本组函数只动「分组 / 主」两个字段，不删节点、不改连线、不动内容与位置 → 一切随时可拆。
// ×N 不单独存：读时 = 组内 live 成员数（删一个自动减一）。「该不该合」由 BEV-203 判定，本层只落库。

/** 组归一化（内部）：组内 live 成员 ≤1 → 整组清空（退回独立）；≥2 但无主 → 最早一张升主。 */
async function normalizeGroup(db: DbLike, groupId: string): Promise<void> {
  const members = await db.select<Array<{ id: string; merge_is_primary: number }>>(
    `SELECT id, merge_is_primary FROM canvas_nodes
       WHERE merge_group_id = ? AND is_deleted = 0 ORDER BY created_at`,
    [groupId],
  );
  if (members.length <= 1) {
    // 清掉所有挂此组号的行（含已软删的），不留游离组号
    await execWithRetry(db, `UPDATE canvas_nodes SET merge_group_id = NULL, merge_is_primary = 0 WHERE merge_group_id = ?`, [groupId]);
    return;
  }
  if (!members.some(m => m.merge_is_primary === 1)) {
    await execWithRetry(db, `UPDATE canvas_nodes SET merge_is_primary = 1 WHERE id = ?`, [members[0].id]);
  }
}

/**
 * 合并：把 secondaryNodeIds 并入 primaryNodeId 所在的合并组（primary 无组则新建）。
 * primary 标主、其余清零；被并入节点若原属别组，离开后那些旧组自动归一化（可能解散）。
 * 只落库分组关系——连线 / 内容 / 位置一律不动，底层节点全部存活 → 随时可拆。返回组 id。
 */
export async function mergeNodes(primaryNodeId: string, secondaryNodeIds: string[]): Promise<string> {
  if (!isTauri()) return '';
  const db = await getDb();
  const ids = [...new Set([primaryNodeId, ...secondaryNodeIds])];
  if (ids.length < 2) throw new Error('合并至少需要两个不同的节点');

  const ph = ids.map(() => '?').join(',');
  const rows = await db.select<Array<{ id: string; book_id: string | null; project_id: string | null; merge_group_id: string | null }>>(
    `SELECT id, book_id, project_id, merge_group_id FROM canvas_nodes WHERE id IN (${ph}) AND is_deleted = 0`,
    ids,
  );
  if (rows.length !== ids.length) throw new Error('合并失败：部分节点不存在或已删除');
  const primary = rows.find(r => r.id === primaryNodeId);
  if (!primary) throw new Error('合并失败：主节点不存在');
  // 同锚校验：合并只在同一本书 / 同一项目内（与连线、簇同纪律）
  const anchorKey = (r: { book_id: string | null; project_id: string | null }) => `${r.book_id ?? ''}|${r.project_id ?? ''}`;
  const key0 = anchorKey(primary);
  if (rows.some(r => anchorKey(r) !== key0)) throw new Error('合并失败：节点锚点不一致（跨书 / 跨项目不可合并）');

  const groupId = primary.merge_group_id ?? crypto.randomUUID();
  const oldGroups = [...new Set(rows.map(r => r.merge_group_id).filter((g): g is string => !!g && g !== groupId))];

  await execWithRetry(db, `UPDATE canvas_nodes SET merge_group_id = ? WHERE id IN (${ph})`, [groupId, ...ids]);
  await execWithRetry(
    db,
    `UPDATE canvas_nodes SET merge_is_primary = CASE WHEN id = ? THEN 1 ELSE 0 END
       WHERE merge_group_id = ? AND is_deleted = 0`,
    [primaryNodeId, groupId],
  );
  for (const g of oldGroups) await normalizeGroup(db, g);
  return groupId;
}

/** 改主：在节点所在合并组内把它设为代表（主），其余清零。不在任何组中则忽略。 */
export async function setMergePrimary(nodeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const rows = await db.select<Array<{ merge_group_id: string | null }>>(
    `SELECT merge_group_id FROM canvas_nodes WHERE id = ?`, [nodeId],
  );
  const groupId = rows[0]?.merge_group_id;
  if (!groupId) return;
  await execWithRetry(
    db,
    `UPDATE canvas_nodes SET merge_is_primary = CASE WHEN id = ? THEN 1 ELSE 0 END
       WHERE merge_group_id = ? AND is_deleted = 0`,
    [nodeId, groupId],
  );
}

/** 解散整个合并组：组内所有成员退回独立卡。底层节点 / 连线 / 内容全不动（纯拆分组）。 */
export async function dissolveMergeGroup(groupId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `UPDATE canvas_nodes SET merge_group_id = NULL, merge_is_primary = 0 WHERE merge_group_id = ?`, [groupId]);
}

/** 拆出单张：把一个节点移出其合并组；移出后剩 ≤1 张则整组自动解散，移走的若是主则组内另立新主。 */
export async function unmergeNode(nodeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const rows = await db.select<Array<{ merge_group_id: string | null }>>(
    `SELECT merge_group_id FROM canvas_nodes WHERE id = ?`, [nodeId],
  );
  const groupId = rows[0]?.merge_group_id;
  if (!groupId) return;
  await execWithRetry(db, `UPDATE canvas_nodes SET merge_group_id = NULL, merge_is_primary = 0 WHERE id = ?`, [nodeId]);
  await normalizeGroup(db, groupId);
}

/** 删除单条边（BEV-154：点选连线 → 删除 / 删节点连带删边共用） */
export async function deleteEdge(edgeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `DELETE FROM canvas_edges WHERE id = ?`, [edgeId]);
}

/** 更新一条边的关系类型 / 标签（BEV-154：点选连线 → 改关系；簇朴素线只改 label，type 传 null） */
export async function updateEdge(
  edgeId: string,
  relationshipType: RelationshipType | null,
  relationshipLabel: string | null,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_edges SET relationship_type = ?, relationship_label = ? WHERE id = ?`,
    [relationshipType, relationshipLabel, edgeId],
  );
}

// ── C3（BEV-120）：跨簇手动边落库 ─────────────────────────────────────────────

/**
 * 写入一条边（C3 跨簇手动连线 / 簇连线 / 提取簇内边共用）。单条 execute + 忙重试。
 * 端点 kind 决定 source_node_id/target_node_id 存的是节点 id 还是簇 id（BEV-152）。
 * 可传入已打开的 db 复用连接（insertCluster 批量写入时用），省去重复 getDb。
 */
export async function insertEdge(edge: CanvasEdge, sharedDb?: DbLike): Promise<void> {
  if (!isTauri()) return;
  const db = sharedDb ?? await getDb();
  assertExactlyOneAnchor(edge.bookId, edge.projectId, '边');
  await execWithRetry(
    db,
    `INSERT INTO canvas_edges
       (id, book_id, project_id, source_node_id, target_node_id, source_kind, target_kind, source_handle, target_handle, relationship_label, relationship_type, evidence_quote, edge_source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [edge.id, edge.bookId, edge.projectId, edge.sourceNodeId, edge.targetNodeId, edge.sourceKind, edge.targetKind,
     edge.sourceHandle, edge.targetHandle,
     edge.relationshipLabel, edge.relationshipType, edge.evidenceQuote, edge.edgeSource, edge.createdAt],
  );
}

/** 翻边写回（BEV-213）：节点移动后把连线两端锚点改到朝向对方的那条边。 */
export async function updateEdgeHandles(
  edgeId: string,
  sourceHandle: string | null,
  targetHandle: string | null,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_edges SET source_handle = ?, target_handle = ? WHERE id = ?`,
    [sourceHandle, targetHandle, edgeId],
  );
}

// ── BEV-172 / A-4：引用(live) 成员 + 派生副本(fork) + 项目内隐藏(exclude) ─────────

/** project_node_overrides.kind 取值（DB 无 CHECK，由本层枚举校验，杜绝脏值） */
export const OVERRIDE_KINDS = ['exclude', 'derive'] as const;
export type OverrideKind = (typeof OVERRIDE_KINDS)[number];

/**
 * 加书入项目 = 建立 live 引用（成员层）。原书的内容节点经 loadProjectScope 实时纳入，不复制；
 * 原书新增节点自动出现在项目。移除书的「降级」归 A-5（BEV-173），本函数只硬删成员行。
 */
export async function addBookToProject(projectId: string, bookId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT OR IGNORE INTO project_books (project_id, book_id, added_at) VALUES (?, ?, ?)`,
    [projectId, bookId, Date.now()],
  );
}

/** 从项目移除一本书（硬删成员行，可逆=重加恢复 live 引用）。降级处理见 A-5。 */
export async function removeBookFromProject(projectId: string, bookId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `DELETE FROM project_books WHERE project_id = ? AND book_id = ?`,
    [projectId, bookId],
  );
}

/**
 * 「并入」集（BEV-232 / BEV-228 子任务④）：返回本项目主题画布里被并入的书 id。
 * loadProjectScope 据此把这些书的 book 锚概念节点叠进主题画布（书粒度，默认干净）。
 */
export async function getIncludedBookIds(projectId: string): Promise<string[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ book_id: string }>>(
    `SELECT book_id FROM project_included_books WHERE project_id = ?`, [projectId],
  );
  return rows.map(r => r.book_id);
}

/**
 * 并入 / 收起一本书（BEV-232）：included=true 写一行、false 删一行。
 * 收起只删并入标记，**保留** canvas_layout 的 project 坐标——下次并入位置复现。
 * 节点显隐由 loadProjectScope 据本表渲染；新书的簇落位由画布自动摆放（index.tsx）兜底。
 */
export async function setBookIncluded(projectId: string, bookId: string, included: boolean): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  if (included) {
    await execWithRetry(
      db,
      `INSERT OR IGNORE INTO project_included_books (project_id, book_id, added_at) VALUES (?, ?, ?)`,
      [projectId, bookId, Date.now()],
    );
  } else {
    await execWithRetry(
      db,
      `DELETE FROM project_included_books WHERE project_id = ? AND book_id = ?`,
      [projectId, bookId],
    );
  }
}

// ── BEV-244：节点来源出处（深读召回 provenance）──────────────────────────────────
/** 画布节点 → 来源句的引文 + 定位。cfi=EPUB epubcfi（转写来源留 null，跳转走时间码）。 */
export interface NodeSource {
  bookId: string;
  quote: string;
  cfi: string | null;
}

/** 读一个节点的来源出处（按 seq 升序；无来源返回空数组）。供「看原文·引文卡」与 D 消费。 */
export async function getNodeSources(nodeId: string): Promise<NodeSource[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ book_id: string; quote: string; cfi: string | null }>>(
    'SELECT book_id, quote, cfi FROM canvas_node_sources WHERE node_id = ? ORDER BY seq',
    [nodeId],
  );
  return rows.map(r => ({ bookId: r.book_id, quote: r.quote, cfi: r.cfi }));
}

/** 写一个节点的来源出处（覆盖式：先清后写，按数组次序定 seq）。提炼到画布时调用。 */
export async function setNodeSources(nodeId: string, sources: NodeSource[]): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const now = Date.now();
  await execWithRetry(db, 'DELETE FROM canvas_node_sources WHERE node_id = ?', [nodeId]);
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    await execWithRetry(
      db,
      'INSERT INTO canvas_node_sources (node_id, book_id, quote, cfi, seq, created_at) VALUES (?,?,?,?,?,?)',
      [nodeId, s.bookId, s.quote, s.cfi, i, now],
    );
  }
}

/** 删书影响（BEV-173 / A-5，读，供 BEV-158 影响预览弹窗）：受影响项目 + 归纳节点 / 连线计数。 */
export interface BookDeletionImpact {
  projects: string[];
  affectedSynthNodes: number;
  affectedEdges: number;
}

/**
 * 删一本书前查影响面：哪些项目引用它、受影响的研究节点数（fork 副本 ∪ synthesis_sources 含本书）、
 * 受影响的跨范围连线数（project 锚边端点为本书 book 锚节点）。纯读，不改任何数据。
 */
export async function getBookDeletionImpact(bookId: string): Promise<BookDeletionImpact> {
  if (!isTauri()) return { projects: [], affectedSynthNodes: 0, affectedEdges: 0 };
  const db = await getDb();
  const projRows = await db.select<Array<{ project_id: string }>>(
    'SELECT project_id FROM project_books WHERE book_id = ?', [bookId],
  );
  const synthRows = await db.select<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM (
       SELECT id FROM canvas_nodes
         WHERE project_id IS NOT NULL AND is_deleted = 0
           AND derived_from_node_id IN (SELECT id FROM canvas_nodes WHERE book_id = ?)
       UNION
       SELECT synth_node_id AS id FROM synthesis_sources WHERE book_id = ?
     )`,
    [bookId, bookId],
  );
  const edgeRows = await db.select<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM canvas_edges
       WHERE project_id IS NOT NULL AND is_deleted = 0
         AND ( (source_kind = 'node' AND source_node_id IN (SELECT id FROM canvas_nodes WHERE book_id = ?))
            OR (target_kind = 'node' AND target_node_id IN (SELECT id FROM canvas_nodes WHERE book_id = ?)) )`,
    [bookId, bookId],
  );
  return {
    projects: projRows.map(r => r.project_id),
    affectedSynthNodes: synthRows[0]?.n ?? 0,
    affectedEdges: edgeRows[0]?.n ?? 0,
  };
}

/**
 * 议题1 派生（fork）：项目镜头下编辑一个引用节点的瞬间，把它复制为项目原生副本（带首次编辑内容），
 * 原引用节点在本项目隐藏并指向副本，本项目研究边改连到副本——整个过程经 Rust 命令单事务原子完成。
 * 返回构造好的副本 CanvasNode（供 store 即时替换内存）。
 */
export async function forkReferenceNode(
  projectId: string,
  originalNodeId: string,
  label: string,
  detail: NodeDetail | null,
): Promise<CanvasNode> {
  const copyId = crypto.randomUUID();
  const now = Date.now();
  const detailJson = serializeNodeDetail(detail);
  if (isTauri()) {
    await invoke('fork_canvas_node', {
      input: { projectId, originalNodeId, copyId, label, detailJson, createdAt: now, now },
    });
  }
  return {
    id: copyId,
    bookId: null,
    projectId,
    clusterId: null,
    label,
    detail,
    nodeSource: 'user',
    derivedFromNodeId: originalNodeId,
    positionX: 0,
    positionY: 0,
    positionLocked: false,
    createdAt: now,
  };
}

/** 撤销 fork：删副本 + 清 derive override + 还原研究边端点 → 恢复引用态。Rust 单事务原子。 */
export async function unforkReferenceNode(projectId: string, originalNodeId: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('unfork_canvas_node', { input: { projectId, originalNodeId } });
}

/**
 * 项目内隐藏一个引用节点（exclude）：写一条无副本的 override，项目视图隐藏该引用节点、原书不受影响。
 * 单语句写入，无需 Rust 事务。可撤销（restoreExcludedNode）。
 */
export async function excludeReferenceNode(projectId: string, nodeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const kind: OverrideKind = 'exclude';
  await execWithRetry(
    db,
    `INSERT OR IGNORE INTO project_node_overrides
       (project_id, original_node_id, kind, replacement_node_id, created_at)
     VALUES (?, ?, ?, NULL, ?)`,
    [projectId, nodeId, kind, Date.now()],
  );
}

/** 撤销项目内隐藏：删除该 exclude override 行 → 引用节点重新出现在项目视图。 */
export async function restoreExcludedNode(projectId: string, nodeId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `DELETE FROM project_node_overrides WHERE project_id = ? AND original_node_id = ? AND kind = 'exclude'`,
    [projectId, nodeId],
  );
}

// ── BEV-336 拖动体系 ──────────────────────────────────────────────────────

/**
 * BEV-336：计算簇应该插入的 sort_key
 * 中点插值；间隙过密时触发 rekey（等差步长）
 */
export async function calculateSortKeyForInsertion(
  parentId: string | null,
  position: 'before' | 'after',
  targetId: string,
  allClusters: CanvasCluster[],
): Promise<number> {
  const siblings = allClusters
    .filter(c => c.parentClusterId === parentId)
    .sort((a, b) => (a.sortKey ?? a.createdAt) - (b.sortKey ?? b.createdAt));

  const targetIdx = siblings.findIndex(c => c.id === targetId);
  if (targetIdx === -1) {
    const last = siblings[siblings.length - 1];
    return (last?.sortKey ?? last?.createdAt ?? 0) + 256;
  }

  const insertIdx = position === 'before' ? targetIdx : targetIdx + 1;
  const prev = siblings[insertIdx - 1];
  const next = siblings[insertIdx];

  let newKey: number;
  if (!prev && !next) newKey = 1000;
  else if (!prev) newKey = (next?.sortKey ?? next?.createdAt ?? 0) - 256;
  else if (!next) newKey = (prev?.sortKey ?? prev?.createdAt ?? 0) + 256;
  else {
    const prevKey = prev.sortKey ?? prev.createdAt;
    const nextKey = next.sortKey ?? next.createdAt;
    newKey = (prevKey + nextKey) / 2;
    if (nextKey - prevKey < 1e-6) {
      const step = 256;
      for (let i = 0; i < siblings.length; i++) {
        await updateClusterSortKey(siblings[i].id, (i + 1) * step);
      }
      newKey = (insertIdx + 1) * step - 128;
    }
  }
  return newKey;
}

/**
 * BEV-336：改簇的 parent 和 sort_key
 */
export async function updateClusterParentAndSortKey(
  clusterId: string,
  newParentId: string | null,
  newSortKey: number | null,   // X5：null=清空 sort_key（撤销精确还原原值）
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_clusters SET parent_cluster_id = ?, sort_key = ? WHERE id = ?`,
    [newParentId, newSortKey, clusterId],
  );
}

/**
 * BEV-336：移动簇到新 parent，含子树 island_id 批量更新
 * X5 修复：sortKey 允许 null，精确恢复原值（含 null）
 */
export async function moveClusterToNewParent(
  draggedClusterId: string,
  newParentId: string | null,
  newSortKey: number | null,
  newIslandId: string | null,
  descendants: string[],
): Promise<void> {
  if (!isTauri()) return;
  await updateClusterParentAndSortKey(draggedClusterId, newParentId, newSortKey ?? null);
  const allToMove = [draggedClusterId, ...descendants];
  for (const clusterId of allToMove) {
    await assignClusterToIsland(clusterId, newIslandId);
  }
}
