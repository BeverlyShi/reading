/**
 * reviewCompare — 审查比对的判等口径（从 reviewEngine 拆出来：编辑器侧的边看批注边编辑也要用，
 * 又不该顺带把审查的数据库口子拉进编辑器）
 */

import type { DocNode } from '../service/migrations/nativeTopic.js';

/** 列表类块（块 id 挂在列表项段落上）。同界面 blockIds.isListBlock */
export function isListBlock(name: string): boolean {
  return name === 'bulletList' || name === 'orderedList' || name === 'taskList' || name === 'listItem' || name === 'taskItem';
}

export function compareNode(node: DocNode, topLevel = true): DocNode {
  const attrs = { ...node.attrs };
  if (topLevel && (node.type === 'paragraph' || node.type === 'heading')) delete attrs.blockId;
  if (node.type === 'table') delete attrs.wikiRaw;
  if (node.type === 'wikiContainer') delete attrs.raw;
  const next = { ...node, ...(node.content ? { content: node.content.map(child => compareNode(child, topLevel && isListBlock(node.type ?? ''))) } : {}) };
  if (Object.keys(attrs).length) next.attrs = attrs;
  else delete next.attrs;
  return next;
}

/** JSON 属性顺序不属于内容差异；只影响比较，不改变写回节点。 */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
    : item);
}

/** 一个顶层节点的比较键：块 id、表格 / 容器的原文缓存、属性顺序都不算差别（边看批注边编辑时逐节点比） */
export function reviewNodeKey(node: DocNode): string {
  return stableJson(compareNode(node));
}
