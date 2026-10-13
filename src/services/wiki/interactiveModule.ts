/**
 * 交互模块的存储契约。原生主题 JSON 里是节点属性；Markdown 页面里是 `reading-module` 围栏块
 * （写法见 @reading/core/wikiModuleFence），两边都无损。
 */
import { Node, type MarkdownToken } from '@tiptap/react';
import { matchModuleFence, parseModuleFence, serializeModuleFence } from '@reading/core/wikiModuleFence';
import { MODULE_SOURCE_LIMIT, MODULE_STATE_LIMIT, MODULE_TEXTS_LIMIT } from '@reading/core/wikiModuleSpec';
import i18n from '@/i18n';

export const MODULE_HTML_LIMIT = MODULE_SOURCE_LIMIT;
export { MODULE_STATE_LIMIT };
export type ModuleState = Record<string, unknown>;
export type ModuleTexts = Record<string, string>;
export type ModuleFormat = 'html' | 'react';
export interface InteractiveModuleAttrs {
  version: number;
  title: string;
  html: string;
  format: ModuleFormat;
  code: string;
  state: ModuleState;
  texts: ModuleTexts;
  layout: 'block' | 'left' | 'right';
  width: number;
}

/** 消息与磁盘都只接受有限大小的 JSON 对象，不接受循环结构或非 JSON 值。 */
export function isModuleState(value: unknown, limit = MODULE_STATE_LIMIT): value is ModuleState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    const json = JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('number');
      if (['undefined', 'function', 'symbol', 'bigint'].includes(typeof item)) throw new Error('json');
      if (item && typeof item === 'object' && !Array.isArray(item)
        && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) throw new Error('object');
      return item;
    });
    return new TextEncoder().encode(json).byteLength <= limit;
  } catch { return false; }
}

export function isModuleTexts(value: unknown): value is ModuleTexts {
  return isModuleState(value, MODULE_TEXTS_LIMIT) && Object.values(value).every(text => typeof text === 'string');
}

export function validateModuleAttrs(attrs: Record<string, unknown>): void {
  if ((attrs.version ?? 1) !== 1) throw new Error(i18n.t('editor:module.invalid.version'));
  if (attrs.format !== undefined && (typeof attrs.format !== 'string' || !['html', 'react'].includes(attrs.format))) throw new Error(i18n.t('editor:module.invalid.format'));
  if (attrs.code !== undefined && (typeof attrs.code !== 'string' || new TextEncoder().encode(attrs.code).byteLength > MODULE_HTML_LIMIT)) throw new Error(i18n.t('editor:module.codeTooLarge'));
  if (attrs.html !== undefined && (typeof attrs.html !== 'string' || new TextEncoder().encode(attrs.html).byteLength > MODULE_HTML_LIMIT)) throw new Error(i18n.t('editor:module.invalid.html'));
  if (attrs.title !== undefined && (typeof attrs.title !== 'string' || attrs.title.length > 120)) throw new Error(i18n.t('editor:module.invalid.title'));
  if (attrs.state !== undefined && !isModuleState(attrs.state)) throw new Error(i18n.t('editor:module.invalid.state'));
  if (attrs.texts !== undefined && !isModuleTexts(attrs.texts)) throw new Error(i18n.t('editor:module.invalid.texts'));
  if (attrs.layout !== undefined && !['block', 'left', 'right'].includes(String(attrs.layout))) throw new Error(i18n.t('editor:module.invalid.layout'));
  if (attrs.width !== undefined && (typeof attrs.width !== 'number' || !Number.isFinite(attrs.width) || attrs.width < 25 || attrs.width > 100)) throw new Error(i18n.t('editor:module.invalid.width'));
}

export const InteractiveModule = Node.create({
  name: 'interactiveModule',
  group: 'block',
  atom: true,
  isolating: true,
  draggable: true,
  addAttributes() {
    return {
      version: { default: 1, rendered: false },
      // i18n-exception: 模块标题默认值会写进文档属性（落盘数据）
      title: { default: '自定义模块', rendered: false },
      html: { default: '', rendered: false },
      format: { default: 'html', rendered: false },
      code: { default: '', rendered: false },
      state: { default: {}, rendered: false },
      texts: { default: {}, rendered: false },
      layout: { default: 'block', rendered: false },
      width: { default: 100, rendered: false },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-interactive-module]', getAttrs: element => {
      try {
        const attrs = JSON.parse(element.getAttribute('data-interactive-module') ?? '');
        if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) return false;
        validateModuleAttrs(attrs);
        return attrs;
      } catch { return false; }
    } }];
  },
  renderHTML({ node }) {
    return ['div', { 'data-interactive-module': JSON.stringify(node.attrs) }, String(node.attrs.title)];
  },
  markdownTokenizer: {
    name: 'interactiveModule',
    level: 'block',
    start: (src: string) => {
      const m = /^`{3,}reading-module/m.exec(src);
      return m ? m.index : -1;
    },
    // 坏块（JSON 坏了、属性不合法）也整段认领：交给普通代码块会丢信息串，见 parseMarkdown
    tokenize: (src: string) => {
      const text = matchModuleFence(src);
      if (!text) return;
      // raw 要连上块尾的换行，marked 靠它推进游标（同 MathBlock）
      const tail = /^[ \t]*\n?/.exec(src.slice(text.length))?.[0] ?? '';
      return { type: 'interactiveModule', raw: text + tail, text };
    },
  },
  parseMarkdown: (token: MarkdownToken) => {
    const text = token.text ?? '';
    const attrs = parseModuleAttrs(text);
    // 认不出的块原样保管，保存时逐字吐回
    return attrs
      ? { type: 'interactiveModule', attrs }
      : { type: 'wikiRawBlock', content: [{ type: 'text', text }] };
  },
  renderMarkdown: node => serializeModuleFence(node.attrs ?? {}),
});

const MODULE_ATTR_KEYS = new Set(['version', 'title', 'html', 'format', 'code', 'state', 'texts', 'layout', 'width']);

/** 围栏块 → 合法的节点属性；结构、JSON 或属性不合法都返回 null。多出的未知键也算不合法（节点存不下，会悄悄丢掉） */
function parseModuleAttrs(block: string): Record<string, unknown> | null {
  const parsed = parseModuleFence(block);
  if (!parsed || Object.keys(parsed.attrs).some(key => !MODULE_ATTR_KEYS.has(key))) return null;
  try {
    validateModuleAttrs(parsed.attrs);
  } catch {
    return null;
  }
  // 序列化时省掉的空值补回来，解析结果与编辑器里的节点属性同形
  return { html: '', code: '', state: {}, texts: {}, ...parsed.attrs };
}

// 示例模块代码：填入后写进用户文档，属用户内容
const COUNTER_MODULE_BODY = [
  // i18n-exception: 示例模块代码（用户内容）
  '<h3>计数器示例</h3>',
  // i18n-exception: 示例模块代码（用户内容）
  '<p>点击后自动保存，重新打开仍保留。</p>',
  // i18n-exception: 示例模块代码（用户内容）
  '<button id="minus" aria-label="减一">−</button>',
  '<output id="count"></output>',
  // i18n-exception: 示例模块代码（用户内容）
  '<button id="plus" aria-label="加一">+</button>',
].join('\n');

export const COUNTER_MODULE_HTML = `<style>
  body { font: 15px system-ui; padding: 20px; color: #171717; }
  button { border: 1px solid #ddd; border-radius: 8px; padding: 8px 16px; background: white; cursor: pointer; }
  output { display: inline-block; min-width: 40px; text-align: center; font-size: 24px; }
</style>
${COUNTER_MODULE_BODY}
<script>
  const api = window.readingModule;
  const render = () => { document.querySelector('#count').textContent = api.getState().count ?? 0; };
  document.querySelector('#minus').addEventListener('click', () => api.setState({ count: (api.getState().count ?? 0) - 1 }));
  document.querySelector('#plus').addEventListener('click', () => api.setState({ count: (api.getState().count ?? 0) + 1 }));
  window.addEventListener('reading:state', render);
  render();
</script>`;
