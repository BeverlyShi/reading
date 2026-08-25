/**
 * tools/readOutline.ts — read_outline 的工具语义层。
 *
 * 库里的大纲是一张平表（节点各自记 parent_id），发给模型要的是**能一眼看懂的嵌套结构**：
 * 议题 → 观点 → 材料三层套起来，每层都把 node_id 摆在最前面——修订时引用节点全靠它，
 * 藏起来 agent 就只能瞎编 id。
 *
 * 纯查表，不做检索、不改任何东西。改大纲的唯一入口是 revise_outline。
 */

import { requiredArg } from './args.js';
import { McpToolError, type McpOutlineTree, type McpToolDeps } from './types.js';
import type { OutlineNode, OutlineSnapshot } from '../outline/types.js';

interface MaterialOut {
  node_id: string;
  text: string;
  source_label: string;
  source_chunk_id?: string;
}

interface ClaimOut {
  node_id: string;
  text: string;
  body?: string;
  attrs?: Record<string, unknown>;
  source_label?: string;
  source_chunk_id?: string;
  materials: MaterialOut[];
}

interface IssueOut {
  node_id: string;
  text: string;
  attrs?: Record<string, unknown>;
  claims: ClaimOut[];
}

/** attrs 为空对象时整个字段不出参：空壳只会占位，模型还得自己判断它是不是空的 */
function attrsOf(node: OutlineNode): { attrs?: Record<string, unknown> } {
  return Object.keys(node.attrs).length > 0 ? { attrs: node.attrs } : {};
}

function childrenOf(snapshot: OutlineSnapshot, parentId: string | null): OutlineNode[] {
  return snapshot.nodes
    .filter(node => node.parentId === parentId)
    .sort((a, b) => a.position - b.position);
}

function toMaterial(node: OutlineNode): MaterialOut {
  return {
    node_id: node.id,
    text: node.text,
    source_label: node.sourceLabel,
    ...(node.sourceChunkId ? { source_chunk_id: node.sourceChunkId } : {}),
  };
}

function toClaim(snapshot: OutlineSnapshot, node: OutlineNode): ClaimOut {
  return {
    node_id: node.id,
    text: node.text,
    // body 不截断：agent 要据此改写内容体，截一半会让它把用户写下的东西改没
    ...(node.body ? { body: node.body } : {}),
    ...attrsOf(node),
    // 观点的出处是可选的（材料那边一定出参），空的整个字段不出：省得模型判断它是不是空壳
    ...(node.sourceLabel ? { source_label: node.sourceLabel } : {}),
    ...(node.sourceChunkId ? { source_chunk_id: node.sourceChunkId } : {}),
    materials: childrenOf(snapshot, node.id).map(toMaterial),
  };
}

function toIssue(snapshot: OutlineSnapshot, node: OutlineNode): IssueOut {
  return {
    node_id: node.id,
    text: node.text,
    ...attrsOf(node),
    claims: childrenOf(snapshot, node.id).map(child => toClaim(snapshot, child)),
  };
}

/** 议题/观点/材料/链接各有多少：判断这份大纲的规模，也是修订前后的对照基线 */
export function countOutline(snapshot: OutlineSnapshot): {
  issues: number;
  claims: number;
  materials: number;
  links: number;
} {
  return {
    issues: snapshot.nodes.filter(n => n.kind === 'issue').length,
    claims: snapshot.nodes.filter(n => n.kind === 'claim').length,
    materials: snapshot.nodes.filter(n => n.kind === 'material').length,
    links: snapshot.links.length,
  };
}

/** 主题名：id 抄错是常态，报错时得把「可用的主题从哪儿来」说清楚 */
export async function requireTopicName(deps: McpToolDeps, topicId: string): Promise<string> {
  const topic = (await deps.listTopics()).find(item => item.id === topicId);
  if (!topic) {
    throw new McpToolError(
      `库里没有 id 为「${topicId}」的主题。topic_id 只能原样抄自 browse_library 的主题总览，`
      + '不是书 id，也不能自己拼。',
    );
  }
  return topic.name;
}

/** 链接：两端都带上文本，否则模型得自己在树里回查两个 id 才知道连的是哪两句话 */
function toLinks(tree: McpOutlineTree): Array<Record<string, unknown>> {
  const textOf = new Map(tree.snapshot.nodes.map(node => [node.id, node.text]));
  return tree.snapshot.links.map(link => ({
    kind: link.kind,
    a_node_id: link.aNodeId,
    a_text: textOf.get(link.aNodeId) ?? '(已删除)',
    b_node_id: link.bNodeId,
    b_text: textOf.get(link.bNodeId) ?? '(已删除)',
    note: link.note,
  }));
}

export async function readOutline(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const topicId = requiredArg(args, 'topic_id', 'topicId');
  const topicName = await requireTopicName(deps, topicId);
  const tree = await deps.readOutline(topicId);

  const version = tree.latestVersion
    ? {
      seq: tree.latestVersion.seq,
      note: tree.latestVersion.note,
      author: tree.latestVersion.author,
    }
    : null;

  // 空大纲不是错误：这个主题只是还没整理过，从零建起来就是了
  if (tree.snapshot.nodes.length === 0) {
    return {
      topic_id: topicId,
      topic: topicName,
      version,
      outline: [],
      links: [],
      counts: countOutline(tree.snapshot),
      note: `主题「${topicName}」还没有大纲。这不是错误——用 revise_outline 从零建：`
        + '第一条 op 是 {op:"add", parent_id:null, text:"议题短语"}，再往议题下挂观点；'
        + '讨论确有进一步展开时才往观点下挂材料。',
    };
  }

  return {
    topic_id: topicId,
    topic: topicName,
    version,
    counts: countOutline(tree.snapshot),
    outline: childrenOf(tree.snapshot, null).map(node => toIssue(tree.snapshot, node)),
    links: toLinks(tree),
    note: '每个节点的 node_id 就是修订时引用它的凭据，原样抄给 revise_outline，不要自己编。',
  };
}
