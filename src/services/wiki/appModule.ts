/**
 * 页面里嵌的内置应用视窗（便签等）。Markdown 页面里是 `reading-app` 围栏块（写法见 @reading/core/wikiAppFence），
 * 编辑器里是一个 atom 节点，属性与围栏信息串同形；应用数据存在库里，不在块里，块删了数据也不丢。
 */
import { Node, type MarkdownToken } from '@tiptap/react';
import {
  APP_FENCE_LANG,
  APP_LAYOUT_DEFAULT,
  APP_WIDTH_DEFAULT,
  isAppId,
  matchAppFence,
  parseAppFence,
  serializeAppFence,
  type AppModuleAttrs,
} from '@reading/core/wikiAppFence';

export type { AppModuleAttrs };

const APP_FENCE_START = new RegExp(String.raw`^\`{3,}${APP_FENCE_LANG}(?![\w-])`, 'm');

/** 节点属性 → 围栏属性：属性对不上形状（剪贴板、旧数据）时按缺省补齐；app 不合法时为空串 */
export function appAttrsOf(attrs: Record<string, unknown>): AppModuleAttrs {
  const width = attrs.width;
  return {
    version: 1,
    app: isAppId(attrs.app) ? attrs.app : '',
    project: typeof attrs.project === 'string' && attrs.project ? attrs.project : null,
    layout: attrs.layout === 'left' || attrs.layout === 'right' ? attrs.layout : APP_LAYOUT_DEFAULT,
    width: typeof width === 'number' && Number.isInteger(width) && width >= 25 && width <= 100 ? width : APP_WIDTH_DEFAULT,
  };
}

export const AppModule = Node.create({
  name: 'appModule',
  group: 'block',
  atom: true,
  isolating: true,
  draggable: true,
  addAttributes() {
    return {
      version: { default: 1, rendered: false },
      app: { default: '', rendered: false },
      project: { default: null, rendered: false },
      layout: { default: APP_LAYOUT_DEFAULT, rendered: false },
      width: { default: APP_WIDTH_DEFAULT, rendered: false },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-app-module]', getAttrs: element => {
      try {
        const attrs = JSON.parse(element.getAttribute('data-app-module') ?? '');
        if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) return false;
        const parsed = parseAppFence(serializeAppFence(appAttrsOf(attrs)));
        return parsed ? { ...parsed } : false;
      } catch { return false; }
    } }];
  },
  renderHTML({ node }) {
    return ['div', { 'data-app-module': JSON.stringify(appAttrsOf(node.attrs)) }];
  },
  markdownTokenizer: {
    name: 'appModule',
    level: 'block',
    start: (src: string) => {
      const m = APP_FENCE_START.exec(src);
      return m ? m.index : -1;
    },
    // 坏块也整段认领：交给普通代码块会丢信息串，见 parseMarkdown
    tokenize: (src: string) => {
      const text = matchAppFence(src);
      if (!text) return;
      // raw 要连上块尾的换行，marked 靠它推进游标（同 interactiveModule）
      const tail = /^[ \t]*\n?/.exec(src.slice(text.length))?.[0] ?? '';
      return { type: 'appModule', raw: text + tail, text };
    },
  },
  parseMarkdown: (token: MarkdownToken) => {
    const text = token.text ?? '';
    const attrs = parseAppFence(text);
    // 认不出的块原样保管，保存时逐字吐回
    return attrs
      ? { type: 'appModule', attrs: { ...attrs } }
      : { type: 'wikiRawBlock', content: [{ type: 'text', text }] };
  },
  renderMarkdown: node => serializeAppFence(appAttrsOf(node.attrs ?? {})),
});
