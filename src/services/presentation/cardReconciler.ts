import type {
  CardBlockPlan,
  JsonObject,
  PresentationDocNode,
  PresentationDocument,
} from '@reading/core/presentation';
import {
  generatedBlockId,
  isEmptyPresentationPlaceholder,
} from '@reading/core/presentation';

export {
  blockComponentData,
  blockComponentRef,
  blockContentValue,
  blockPresentationValue,
  countUserBlocks,
  findGeneratedBlocks,
  generatedBlockId,
  generatedBlockKey,
  parsePresentationDocument,
} from '@reading/core/presentation';
export type { PresentationDocNode, PresentationDocument } from '@reading/core/presentation';

export interface ComponentSnapshot {
  id: string;
  name: string;
  height: number;
  fields: unknown[];
  body: string;
}

function textNode(text: string): PresentationDocNode[] {
  return text ? [{ type: 'text', text }] : [];
}

function paragraph(text: string): PresentationDocNode {
  return { type: 'paragraph', content: textNode(text) };
}

function metadata(block: CardBlockPlan, blockId: string): Record<string, unknown> {
  return {
    presentationBlockId: blockId,
    presentationBlockKey: block.key,
    outlineNodeIds: [...block.outline_node_ids],
  };
}

function listItems(block: Extract<CardBlockPlan, { type: 'bullet_list' | 'ordered_list' | 'task_list' }>) {
  const task = block.type === 'task_list';
  return block.items.map(item => ({
    type: task ? 'taskItem' : 'listItem',
    ...(task ? { attrs: { checked: item.checked ?? false } } : {}),
    content: [paragraph(item.text)],
  }));
}

export function cardBlockToDocNode(
  block: CardBlockPlan,
  blockId: string,
  component: ComponentSnapshot | null = null,
): PresentationDocNode {
  const attrs = metadata(block, blockId);
  switch (block.type) {
    case 'paragraph':
      return { type: 'paragraph', attrs, content: textNode(block.text) };
    case 'heading2':
    case 'heading3':
      return {
        type: 'heading',
        attrs: { ...attrs, level: block.type === 'heading2' ? 2 : 3 },
        content: textNode(block.text),
      };
    case 'bullet_list':
    case 'ordered_list':
    case 'task_list':
      return {
        type: block.type === 'bullet_list' ? 'bulletList'
          : block.type === 'ordered_list' ? 'orderedList' : 'taskList',
        attrs,
        content: listItems(block),
      };
    case 'blockquote': {
      const quote = paragraph(block.text);
      const source = paragraph(block.source_label);
      if (block.source_chunk_id) {
        source.content = source.content?.map(node => ({
          ...node,
          marks: [{ type: 'sourceRef', attrs: { chunkId: block.source_chunk_id } }],
        }));
      }
      return {
        type: 'blockquote',
        attrs,
        content: block.source_label ? [quote, source] : [quote],
      };
    }
    case 'table':
      return {
        type: 'table',
        attrs,
        content: [
          {
            type: 'tableRow',
            content: block.columns.map(column => ({
              type: 'tableHeader',
              content: [paragraph(column)],
            })),
          },
          ...block.rows.map(row => ({
            type: 'tableRow',
            content: row.cells.map(cell => ({ type: 'tableCell', content: [paragraph(cell)] })),
          })),
        ],
      };
    case 'divider':
      return { type: 'horizontalRule', attrs };
    case 'component':
      if (!component) throw new Error(`找不到组件资产：${block.component.id}`);
      return {
        type: 'compBlock',
        attrs: {
          ...attrs,
          presentationComponentId: block.component.id,
          presentationComponentVersion: block.component.version,
          compName: component.name,
          height: component.height,
          fields: component.fields,
          body: component.body,
          data: block.data,
        },
      };
  }
}

export function withComponentData(node: PresentationDocNode, data: JsonObject): PresentationDocNode {
  return { ...node, attrs: { ...(node.attrs ?? {}), data } };
}

/** 将生成块转成普通用户块，保留可见内容和组件快照，仅移除 presentation 管理元数据。 */
export function detachPresentationBlock(node: PresentationDocNode): PresentationDocNode {
  const copy = structuredClone(node);
  if (!copy.attrs) return copy;
  delete copy.attrs.presentationBlockId;
  delete copy.attrs.presentationBlockKey;
  delete copy.attrs.outlineNodeIds;
  delete copy.attrs.presentationComponentId;
  delete copy.attrs.presentationComponentVersion;
  return copy;
}

/**
 * 所有生成块作为一个连续组对账；用户块对象与相对顺序原样保留。
 * 旧文档没有生成块时，生成组放在用户块之前。
 */
export function reconcilePresentationDocument(
  current: PresentationDocument,
  desiredGenerated: PresentationDocNode[],
): PresentationDocument {
  const desiredById = new Map(desiredGenerated.flatMap(node => {
    const id = generatedBlockId(node);
    return id ? [[id, node] as const] : [];
  }));
  const detachedDesired = desiredGenerated.filter(node => !generatedBlockId(node));
  const consumedDetached = new Set<number>();
  const emitted = new Set<string>();
  const content: PresentationDocNode[] = [];
  for (const node of current.content) {
    const id = generatedBlockId(node);
    if (!id) {
      if (!(desiredGenerated.length > 0 && isEmptyPresentationPlaceholder(node))) content.push(node);
      continue;
    }
    const desired = desiredById.get(id);
    if (desired && !emitted.has(id)) {
      content.push(desired);
      emitted.add(id);
    } else if (emitted.has(id)) {
      // splitBlock 等异常路径可能复制管理 id；重复项降级成用户块，绝不能静默丢字。
      content.push(detachPresentationBlock(node));
    } else {
      const detached = detachPresentationBlock(node);
      const match = detachedDesired.findIndex((candidate, index) =>
        !consumedDetached.has(index) && JSON.stringify(candidate) === JSON.stringify(detached));
      if (match >= 0) {
        content.push(detachedDesired[match]);
        consumedDetached.add(match);
      }
    }
  }

  for (let index = 0; index < desiredGenerated.length; index += 1) {
    const desired = desiredGenerated[index];
    const id = generatedBlockId(desired);
    if (!id || emitted.has(id)) continue;
    const nextIds = desiredGenerated.slice(index + 1)
      .map(generatedBlockId).filter((item): item is string => !!item && emitted.has(item));
    const nextIndex = nextIds.length
      ? content.findIndex(node => generatedBlockId(node) === nextIds[0]) : -1;
    if (nextIndex >= 0) content.splice(nextIndex, 0, desired);
    else {
      const previousIds = desiredGenerated.slice(0, index)
        .map(generatedBlockId).filter((item): item is string => !!item && emitted.has(item));
      const previousId = previousIds[previousIds.length - 1];
      const previousIndex = previousId
        ? content.findIndex(node => generatedBlockId(node) === previousId) : -1;
      content.splice(previousIndex >= 0 ? previousIndex + 1 : 0, 0, desired);
    }
    emitted.add(id);
  }
  detachedDesired.forEach((node, index) => {
    if (!consumedDetached.has(index)) content.push(node);
  });
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}
