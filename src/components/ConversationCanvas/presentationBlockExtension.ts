/**
 * AI 生成块在 TipTap 文档中的稳定身份。用户自建块默认没有 id；扩展只负责
 * 让已有 id 不被编辑器的 schema 丢掉，不会在用户输入时自动生成 id。
 */
import { Extension } from '@tiptap/react';

export const PRESENTATION_BLOCK_ID_ATTR = 'presentationBlockId';
export const PRESENTATION_BLOCK_KEY_ATTR = 'presentationBlockKey';
export const PRESENTATION_OUTLINE_NODE_IDS_ATTR = 'outlineNodeIds';

const PRESENTATION_BLOCK_NODE_TYPES = [
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'table',
  'horizontalRule',
  'compBlock',
];

export const PresentationBlockMetadata = Extension.create({
  name: 'presentationBlockMetadata',

  addGlobalAttributes() {
    return [{
      types: PRESENTATION_BLOCK_NODE_TYPES,
      attributes: {
        [PRESENTATION_BLOCK_ID_ATTR]: {
          default: null,
          keepOnSplit: false,
          parseHTML: element => element.getAttribute('data-presentation-block-id'),
          renderHTML: attributes => {
            const id = attributes[PRESENTATION_BLOCK_ID_ATTR];
            return typeof id === 'string' && id ? { 'data-presentation-block-id': id } : {};
          },
        },
        [PRESENTATION_BLOCK_KEY_ATTR]: stringAttribute(PRESENTATION_BLOCK_KEY_ATTR, 'data-presentation-block-key'),
        [PRESENTATION_OUTLINE_NODE_IDS_ATTR]: {
          default: null,
          keepOnSplit: false,
          parseHTML: element => parseStringArray(element.getAttribute('data-presentation-outline-node-ids')),
          renderHTML: attributes => {
            const ids = attributes[PRESENTATION_OUTLINE_NODE_IDS_ATTR];
            return Array.isArray(ids) && ids.every(id => typeof id === 'string')
              ? { 'data-presentation-outline-node-ids': JSON.stringify(ids) }
              : {};
          },
        },
      },
    }, {
      types: ['compBlock'],
      attributes: {
        presentationComponentId: stringAttribute('presentationComponentId', 'data-presentation-component-id'),
        presentationComponentVersion: {
          default: null,
          keepOnSplit: false,
          parseHTML: element => {
            const value = Number(element.getAttribute('data-presentation-component-version'));
            return Number.isInteger(value) && value > 0 ? value : null;
          },
          renderHTML: attributes => {
            const version = attributes.presentationComponentVersion;
            return Number.isInteger(version) && version > 0
              ? { 'data-presentation-component-version': String(version) }
              : {};
          },
        },
      },
    }];
  },
});

function stringAttribute(attributeName: string, htmlName: string) {
  return {
    default: null,
    keepOnSplit: false,
    parseHTML: (element: HTMLElement) => element.getAttribute(htmlName),
    renderHTML: (attributes: Record<string, unknown>) => {
      const value = attributes[attributeName];
      return typeof value === 'string' && value ? { [htmlName]: value } : {};
    },
  };
}

function parseStringArray(value: string | null): string[] | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every(item => typeof item === 'string') ? parsed : null;
  } catch {
    return null;
  }
}
