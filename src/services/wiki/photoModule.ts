/**
 * 总结页里的照片模块（批 2）。Markdown 页面里是 `reading-photos` 围栏块（写法见 @reading/core/wikiPhotoFence），
 * 编辑器里是一个 atom 节点，属性与围栏块体 JSON 同形；照片本身不复制，只记照片集与照片 id。
 */
import { Node, type MarkdownToken } from '@tiptap/react';
import {
  PHOTO_FENCE_LANG,
  PHOTO_LAYOUT_DEFAULT,
  PHOTO_WIDTH_DEFAULT,
  matchPhotoFence,
  parsePhotoFence,
  serializePhotoFence,
  type PhotoModuleAttrs,
} from '@reading/core/wikiPhotoFence';

export type { PhotoModuleAttrs };

const PHOTO_FENCE_START = new RegExp(String.raw`^\`{3,}${PHOTO_FENCE_LANG}`, 'm');

/** 节点属性 → 围栏属性：属性对不上形状（剪贴板、旧数据）时按缺省补齐 */
export function photoAttrsOf(attrs: Record<string, unknown>): PhotoModuleAttrs {
  const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  const groups = Array.isArray(attrs.groups)
    ? (attrs.groups as unknown[]).flatMap(group => (group && typeof group === 'object' && typeof (group as { name?: unknown }).name === 'string'
      ? [{ name: (group as { name: string }).name, photos: list((group as { photos?: unknown }).photos) }]
      : []))
    : null;
  return {
    version: 1,
    album: typeof attrs.album === 'string' ? attrs.album : '',
    since: typeof attrs.since === 'number' && Number.isFinite(attrs.since) ? attrs.since : 0,
    photos: list(attrs.photos),
    groups,
    keep: list(attrs.keep),
    layout: attrs.layout === 'left' || attrs.layout === 'right' ? attrs.layout : PHOTO_LAYOUT_DEFAULT,
    width: typeof attrs.width === 'number' && attrs.width >= 25 && attrs.width <= 100 ? attrs.width : PHOTO_WIDTH_DEFAULT,
  };
}

export const PhotoModule = Node.create({
  name: 'photoModule',
  group: 'block',
  atom: true,
  isolating: true,
  draggable: true,
  addAttributes() {
    return {
      version: { default: 1, rendered: false },
      album: { default: '', rendered: false },
      since: { default: 0, rendered: false },
      photos: { default: [], rendered: false },
      groups: { default: null, rendered: false },
      keep: { default: [], rendered: false },
      layout: { default: PHOTO_LAYOUT_DEFAULT, rendered: false },
      width: { default: PHOTO_WIDTH_DEFAULT, rendered: false },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-photo-module]', getAttrs: element => {
      try {
        const attrs = JSON.parse(element.getAttribute('data-photo-module') ?? '');
        if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) return false;
        const parsed = parsePhotoFence(serializePhotoFence(photoAttrsOf(attrs)));
        return parsed ? { ...parsed } : false;
      } catch { return false; }
    } }];
  },
  renderHTML({ node }) {
    return ['div', { 'data-photo-module': JSON.stringify(photoAttrsOf(node.attrs)) }];
  },
  markdownTokenizer: {
    name: 'photoModule',
    level: 'block',
    start: (src: string) => {
      const m = PHOTO_FENCE_START.exec(src);
      return m ? m.index : -1;
    },
    // 坏块也整段认领：交给普通代码块会丢信息串，见 parseMarkdown
    tokenize: (src: string) => {
      const text = matchPhotoFence(src);
      if (!text) return;
      // raw 要连上块尾的换行，marked 靠它推进游标（同 interactiveModule）
      const tail = /^[ \t]*\n?/.exec(src.slice(text.length))?.[0] ?? '';
      return { type: 'photoModule', raw: text + tail, text };
    },
  },
  parseMarkdown: (token: MarkdownToken) => {
    const text = token.text ?? '';
    const attrs = parsePhotoFence(text);
    // 认不出的块原样保管，保存时逐字吐回
    return attrs
      ? { type: 'photoModule', attrs: { ...attrs } }
      : { type: 'wikiRawBlock', content: [{ type: 'text', text }] };
  },
  renderMarkdown: node => serializePhotoFence(photoAttrsOf(node.attrs ?? {})),
});
