/**
 * outline/types.ts — 大纲的快照与原语类型。
 *
 * 大纲三层定死：一级议题(issue，短语) / 二级观点(claim，陈述句) / 三级材料(material，引文带出处)。
 * 层级不由调用方指定，而是**由父节点推出**：根下必是 issue、issue 下必是 claim、claim 下必是
 * material、material 下不能再有东西。
 *
 * 原语的字段名用 snake_case：这些对象直接就是 agent 发过来的 JSON（`ops_json` 原样落库），
 * 与其在边界上来回转名，不如让类型贴着协议长。快照侧（OutlineNode/OutlineLink）是内部结构，
 * 照仓库惯例用 camelCase。
 */

export type OutlineKind = 'issue' | 'claim' | 'material';
export type OutlineConfidence = 'confirmed' | 'doubtful' | 'pending';
export type OutlineLinkKind = 'conflict' | 'contrast';
/** 材料的出处种类：'chunk'=库内原文锚，'free'=自由文本出处。 */
export type OutlineSourceKind = 'chunk' | 'free';

export interface OutlineNode {
  id: string;
  topicId: string;
  /** null = 一级议题 */
  parentId: string | null;
  kind: OutlineKind;
  /** 同层排序，每次应用后重排为 0..n-1 */
  position: number;
  /** 议题短语 / 观点句 / 材料引文 */
  text: string;
  /** 卡片内容体（纯文本，空行分段），仅 claim */
  body: string | null;
  /** 仅 claim，默认 'pending' */
  confidence: OutlineConfidence | null;
  /** 投影属性开放键值对；issue 的模板选择存 attrs.template */
  attrs: Record<string, unknown>;
  sourceKind: OutlineSourceKind | null;
  /** 库内锚（不设 FK，书删后锚失效但材料靠 sourceLabel 自足） */
  sourceChunkId: string | null;
  /** 人话出处快照（书名+章节 / 自由文本） */
  sourceLabel: string;
  /** 投影映射：issue→region */
  canvasRegionId: string | null;
  /** 投影映射：claim→card */
  canvasCardId: string | null;
}

export interface OutlineLink {
  id: string;
  topicId: string;
  /** 无向，规范序 aNodeId < bNodeId */
  aNodeId: string;
  bNodeId: string;
  kind: OutlineLinkKind;
  note: string;
}

export interface OutlineSnapshot {
  nodes: OutlineNode[];
  links: OutlineLink[];
}

/** 材料的出处：库内锚或自由文本二选一。 */
export type OutlineSourceInput = { chunk_id: string } | { label: string };

export interface OutlineAddOp {
  op: 'add';
  /** null = 加一级议题；否则 kind 由父推出 */
  parent_id: string | null;
  /** 同层插入位置（插在它后面）；缺省/null = 末尾 */
  after_id?: string | null;
  text: string;
  /** 仅 claim */
  body?: string | null;
  attrs?: Record<string, unknown>;
  /** 仅 material，且必填 */
  source?: OutlineSourceInput;
  /** 供同批后续 op 引用这个还没落库的新节点 */
  temp_id?: string;
}

export interface OutlineRemoveOp {
  op: 'remove';
  /** 级联删整棵子树 + 相关链接 */
  node_id: string;
}

export interface OutlineUpdateOp {
  op: 'update';
  node_id: string;
  text?: string;
  /** 仅 claim */
  body?: string | null;
  /** 仅 claim */
  confidence?: OutlineConfidence;
  /** 与原 attrs 浅合并 */
  attrs?: Record<string, unknown>;
  // 下面四个不是能改的字段，声明出来只为在运行时把它们挡回去并给人话报错
  // （出处锚点一旦落定就不许改，要换出处只能删了重加）。
  source?: unknown;
  source_kind?: unknown;
  source_chunk_id?: unknown;
  source_label?: unknown;
}

export interface OutlineMoveOp {
  op: 'move';
  node_id: string;
  /** 缺省 = 不换父，只调同层顺序 */
  new_parent_id?: string | null;
  after_id?: string | null;
}

export interface OutlineMergeOp {
  op: 'merge';
  /** 保留的那个 */
  into_node_id: string;
  /** 被并掉的那个：子节点与链接归入 into，自身删除 */
  from_node_id: string;
  new_text?: string;
}

export interface OutlineSplitPart {
  text: string;
  /** 原节点子节点的分配，两份合起来必须不重不漏 */
  child_ids: string[];
}

export interface OutlineSplitOp {
  op: 'split';
  node_id: string;
  /** 恰好两项 */
  into: OutlineSplitPart[];
}

export interface OutlineLinkOp {
  op: 'link';
  a: string;
  b: string;
  kind: OutlineLinkKind;
  note?: string;
}

export interface OutlineUnlinkOp {
  op: 'unlink';
  a: string;
  b: string;
  kind: OutlineLinkKind;
}

export type OutlineOp =
  | OutlineAddOp
  | OutlineRemoveOp
  | OutlineUpdateOp
  | OutlineMoveOp
  | OutlineMergeOp
  | OutlineSplitOp
  | OutlineLinkOp
  | OutlineUnlinkOp;

/**
 * 应用原语所需的外部能力。纯函数模块不碰数据库，由调用方注入。
 */
export interface OutlineOpsContext {
  /**
   * 新节点/新链接的 id。带 kind 只为让实现能给不同前缀（'on_' / 'ol_'）；
   * 不关心前缀的实现照样可以传一个无参函数进来。
   */
  genId(kind: 'node' | 'link'): string;
  /**
   * 新节点归属的主题。快照本身不带主题（只有 nodes/links），空大纲上加第一个议题时
   * 没处推——由调用方给；缺省则沿用快照里已有节点的 topicId。
   */
  topicId?: string;
  /** 毫秒时间戳 */
  now(): number;
  /** add material 带 chunk_id 时生成人话出处；查不到返回 null（命令层会报错） */
  resolveChunkLabel?(chunkId: string): { label: string } | null;
}

export type OutlineApplyResult =
  | { snapshot: OutlineSnapshot; errors: null }
  | { snapshot: null; errors: string[] };
