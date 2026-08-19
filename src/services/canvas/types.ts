/**
 * canvas/types.ts — 画布领域的类型与公共常量（从 canvasService.ts 拆出）
 * 纯类型 + 常量，无运行时依赖，供其余 canvas/* 子模块与所有消费方引用。
 */

export type RelationshipType =
  | 'caused_by' | 'composed_of' | 'contrasts_with' | 'supports' | 'addresses'
  // 大纲 2.0（PRD 5.5）：冲突 = 两个观点结论相斥；引用 = 轻量指向别处的主位置观点
  | 'conflicts' | 'references';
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

/** 7 种关系类型枚举（C1 提取 / C3 手动连线共用；后两种为大纲 2.0 扩充） */
export const REL_TYPES: RelationshipType[] = [
  'caused_by', 'composed_of', 'contrasts_with', 'supports', 'addresses',
  'conflicts', 'references',
];
/** 关系类型 → 中文短描述（relationship_label 兜底 / 回退选择器展示） */
export const REL_LABEL_CN: Record<RelationshipType, string> = {
  caused_by: '导致',
  composed_of: '组成',
  contrasts_with: '对比',
  supports: '支撑',
  addresses: '解决',
  conflicts: '冲突',
  references: '引用',
};

/**
 * 结论卡版式（BEV-285）：null = 旧图簇（无版式，走旧图渲染）；非空 = 新结论卡，决定渲染器与排布。
 * BEV-297：'card' = 统一卡片模型哨兵（结论+摘要+积木，成员节点渲 CanvasNode）——过渡期判别用，
 * 存量迁移完成后停写；其余 7 值为 archetype 体系遗留（不再生成，存量照常渲染）。
 */
export type CanvasArchetype =
  | 'card'
  | 'points' | 'chain' | 'contrast' | 'unit' | 'problem_solution' | 'metric' | 'hierarchy';

/**
 * 大纲节点形态（大纲 2.0 / v74，落在 canvas_clusters.node_kind）：
 * 'claim' 观点卡（一句能独立成立的判断）/ 'question' 问题卡（尚无结论的研究问题）。
 * 缺省视为 'claim'（存量簇全按观点处理）。
 */
export type ClusterNodeKind = 'claim' | 'question';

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
  /** 维度簇的二级提纲清单（框架型提炼产物）；null = 不是维度簇 / 无提纲。
   *  只读展示，本期不可编辑。 */
  outline?: string[] | null;
  /** 大纲 2.0：观点 / 问题的形态标记；缺省视为 'claim'。 */
  nodeKind?: ClusterNodeKind;
  createdAt: number;
}

/**
 * 岛（BEV-271 / BEV-272 群岛模型）：主题簇之上的语义分组层（单层、不嵌套）。
 * 锚点与簇同口径：book 锚岛填 bookId，project 锚岛填 projectId，恰好一个非空。
 * title 为岛名（LLM 起草 / 用户可改）；position_* 供 P4 拖岛 / pin 落库。
 */
/**
 * 岛形态（大纲 2.0 / v76）：'chapter' 正式章节 / 'inbox' 待整理区哨兵岛（每个研究主题一个）。
 * 缺省视为 'chapter'。
 */
export type IslandKind = 'chapter' | 'inbox';

export interface CanvasIsland {
  id: string;
  bookId: string | null;
  projectId: string | null;
  title: string;
  /** 标题是否用户手改（BEV-277 / T1）：true → 自动命名逻辑永不覆盖；false → 自动名，可被并列升级。 */
  titleLocked: boolean;
  positionX: number;
  positionY: number;
  positionLocked: boolean;
  /** 大纲 2.0：章节写作顺序；null = 尚未补写，顺序仍回退岛坐标旧序。 */
  orderIndex?: number | null;
  /** 大纲 2.0：正式章节 / 待整理区哨兵岛；缺省视为 'chapter'。 */
  kind?: IslandKind;
  createdAt: number;
}

/**
 * 材料（大纲 2.0 / v75）：Agent 从指定问答范围归纳出的、支撑某个观点的内容。
 * 只存归纳后的内容，不区分逐字/提炼形态、不记作者，本期不承担原文引用与溯源。
 */
export interface CanvasMaterial {
  id: string;
  /** 所支撑的观点（簇 id）——材料不脱离观点独立存在，也不单独进待整理区。 */
  clusterId: string;
  /** 积木压平出来的纯文本（写入时自动生成）：文章生成、向量召回等下游读它，不读积木。 */
  content: string;
  /**
   * 材料的积木（大纲 2.0 批次二）：一条材料 = 一个主题 = 一个积木，title 即主题标题。
   * 落 block_json，是内容的**事实源**；读取侧永远有值（存量行 / 坏 JSON 降级为文本积木），
   * 写入侧可缺省——只给 content 的纯文本调用方照旧可用（block_json 留空即文本积木）。
   */
  block?: Section;
  /** 材料对观点的作用；null = 未标注。仅用于组织与呈现，不代表内容形态。 */
  role: MaterialRole | null;
  /** 归纳自哪条问答消息（ai_conversations.id）；null = 用户手加 / 追不到出处。 */
  sourceMessageId: string | null;
  /** 内容来源记账，与节点 detail.origin 同口径；缺省视为 'ai'。 */
  origin?: NodeOrigin;
  /** 观点内材料顺序；null = 回退 createdAt 旧序。 */
  orderIndex?: number | null;
  createdAt: number;
}

/** 材料角色（PRD 5.4）：证据 / 例子 / 定义 / 机制 / 步骤。 */
export type MaterialRole = 'evidence' | 'example' | 'definition' | 'mechanism' | 'step';
/** 同上的取值清单（工具 schema 的枚举照它生成，两处各写一遍迟早漂移）。 */
export const MATERIAL_ROLES: MaterialRole[] = ['evidence', 'example', 'definition', 'mechanism', 'step'];

/**
 * 文章产出物状态（write_article / v82）：generating 流式写作中 / done 正常收尾 /
 * aborted 用户中止 / error 出错中断。后两态照样留行——写了一半的文章仍是产出物。
 */
export type CanvasArticleStatus = 'generating' | 'done' | 'aborted' | 'error';

/**
 * 生成文章的产出物（write_article / v82）：画布上的一个持久节点，不是一次性草稿。
 * 一个范围（主题 + 章节）只对应一个产出物，重写即覆盖——id 与 createdAt 保持不变，
 * 画布节点的身份不因重写而漂移（唯一约束在 DB 侧兜底，见 v82）。
 */
export interface CanvasArticle {
  id: string;
  /** 所属研究主题（projects.id），与 ChangeSet 同口径。 */
  topicId: string;
  /** 写作范围：''=整纲；否则为章节岛 id（canvas_islands.id）。 */
  islandId: string;
  title: string;
  /** 全文 markdown；流式途中是写到当下的半成品。 */
  content: string;
  status: CanvasArticleStatus;
  /** 用户这次写作提的额外要求；'' = 没提。 */
  instruction: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * ChangeSet 状态（大纲 2.0 / v77）：pending 已落待执行 / applied 已写入 /
 * awaiting_confirm 高风险待确认（不另建表，就是这一档状态）/ rolled_back 已撤销。
 */
export type CanvasChangeSetStatus = 'pending' | 'applied' | 'awaiting_confirm' | 'rolled_back';
/** 单条操作状态：pending 待执行 / applied 已写入 / rejected 校验驳回 / rolled_back 已撤销。 */
export type CanvasChangeOpStatus = 'pending' | 'applied' | 'rejected' | 'rolled_back';
/** 操作风险（PRD 4.4）：low 直接执行 / high 事前确认。由系统重算，不采信模型自报。 */
export type CanvasChangeRisk = 'low' | 'high';

/**
 * ChangeSet（大纲 2.0 / v77）：Agent 一次写入大纲的最小可撤销单位。
 * summary/payload/appliedResult 三处 JSON 原文在本层只搬运不解析——它们的结构属于
 * 变更计划协议（执行器所有），类型层过早固化只会绑死协议演进。
 */
export interface CanvasChangeSet {
  /** planId：系统对计划内容算的确定性指纹（模型不产任何 id）。 */
  id: string;
  /** 产出该计划的 Agent 任务；null = 非任务链路产生（如确定性命令）。 */
  taskId: string | null;
  /** 目标研究主题（projects.id）。 */
  topicId: string;
  status: CanvasChangeSetStatus;
  /** 计划所依据的 projects.outline_version，执行前比对，过期整批驳回。 */
  basedOnVersion: number;
  /** 本次提炼依据的消息 id；坏值/缺失一律回落空数组。 */
  sourceMessageIds: string[];
  /** 变更汇总 JSON 原文；null = 尚未生成。 */
  summaryJson: string | null;
  createdAt: number;
}

/** ChangeSet 内的单条操作（大纲 2.0 / v77）；(changeSetId, seq) 唯一，seq 序即执行序。 */
export interface CanvasChangeOp {
  changeSetId: string;
  seq: number;
  /** 十二种操作类型之一；枚举随变更计划协议定义，本层不收敛。 */
  opType: string;
  /** 涉及既有对象时的目标 id；新建类操作为 null。 */
  targetId: string | null;
  /** 操作载荷 JSON 原文。 */
  payloadJson: string | null;
  /** 系统重算的风险级别；null = 尚未评定。 */
  risk: CanvasChangeRisk | null;
  /** 变更理由（提交协议里必填，存量/异常行可能为空）。 */
  reason: string | null;
  status: CanvasChangeOpStatus;
  /** 执行产物 JSON 原文（如新对象真实 id）；崩溃续跑据此认「这条已做过」。 */
  appliedResultJson: string | null;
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
