import type {
  CardBlockType,
  JsonObject,
  JsonValue,
  PresentationAssetRef,
} from './types.js';

export interface PresentationDocNode {
  type: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  text?: string;
  content?: PresentationDocNode[];
}

export interface PresentationDocument extends PresentationDocNode {
  type: 'doc';
  content: PresentationDocNode[];
}

const emptyDocument = (): PresentationDocument => ({
  type: 'doc',
  content: [{ type: 'paragraph' }],
});

export function parsePresentationDocument(raw: string): PresentationDocument {
  if (!raw) return emptyDocument();
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyDocument();
    const node = value as PresentationDocNode;
    return node.type === 'doc' && Array.isArray(node.content)
      ? node as PresentationDocument : emptyDocument();
  } catch {
    return emptyDocument();
  }
}

export function generatedBlockId(node: PresentationDocNode): string | null {
  const id = node.attrs?.presentationBlockId;
  return typeof id === 'string' && id ? id : null;
}

export function generatedBlockKey(node: PresentationDocNode): string | null {
  const key = node.attrs?.presentationBlockKey;
  return typeof key === 'string' && key ? key : null;
}

export function isEmptyPresentationPlaceholder(node: PresentationDocNode): boolean {
  return node.type === 'paragraph'
    && (!node.content || node.content.every(child =>
      child.type === 'text' && !(child.text ?? '').trim()));
}

export function countUserBlocks(document: PresentationDocument): number {
  return document.content.filter(node =>
    !generatedBlockId(node) && !isEmptyPresentationPlaceholder(node)).length;
}

export function findGeneratedBlocks(document: PresentationDocument): Map<string, PresentationDocNode> {
  return new Map(document.content.flatMap(node => {
    const id = generatedBlockId(node);
    return id ? [[id, node] as const] : [];
  }));
}

export function blockComponentRef(
  node: PresentationDocNode | null,
): PresentationAssetRef<'component'> | null {
  const id = node?.attrs?.presentationComponentId;
  const version = node?.attrs?.presentationComponentVersion;
  return typeof id === 'string' && id && typeof version === 'number'
    ? { kind: 'component', id, version } : null;
}

export function blockComponentData(node: PresentationDocNode | null): JsonObject | null {
  if (node?.type !== 'compBlock') return null;
  const data = node.attrs?.data;
  return data && typeof data === 'object' && !Array.isArray(data) ? data as JsonObject : {};
}

/** 内容比较忽略管理元数据与组件 data；组件 data 始终走独立 aspect。 */
export function blockContentValue(node: PresentationDocNode | null): JsonValue {
  if (!node) return null;
  const copy = structuredClone(node);
  if (copy.attrs) {
    delete copy.attrs.presentationBlockId;
    delete copy.attrs.presentationBlockKey;
    delete copy.attrs.outlineNodeIds;
    delete copy.attrs.data;
  }
  return copy as unknown as JsonValue;
}

export function blockType(node: PresentationDocNode | null): CardBlockType {
  if (!node) return 'paragraph';
  if (node.type === 'heading') return Number(node.attrs?.level) === 3 ? 'heading3' : 'heading2';
  return ({
    paragraph: 'paragraph',
    bulletList: 'bullet_list',
    orderedList: 'ordered_list',
    taskList: 'task_list',
    blockquote: 'blockquote',
    table: 'table',
    horizontalRule: 'divider',
    compBlock: 'component',
  } as Record<string, CardBlockType>)[node.type] ?? 'paragraph';
}

export function blockPresentationValue(node: PresentationDocNode | null): JsonValue {
  if (!node) return null;
  const component = blockComponentRef(node);
  return {
    type: blockType(node),
    component: component ? { ...component } as unknown as JsonValue : null,
  };
}

/** 卡片级呈现摘要不包含正文文字或组件 data，只描述受管理块的视觉结构。 */
export function cardPresentationSummary(docJson: string): JsonValue {
  return parsePresentationDocument(docJson).content.flatMap(node => {
    if (!generatedBlockId(node)) return [];
    return [{
      key: generatedBlockKey(node),
      type: blockType(node),
      component: blockComponentRef(node),
      presentation: blockPresentationValue(node),
    } as unknown as JsonValue];
  });
}
