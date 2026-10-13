/**
 * tools/moduleFold.ts — 自定义模块在 MCP 读写里的折叠与还原。
 *
 * 模块源码最多 512KB，原样喂给模型会撑爆上下文，也会让搜索命中组件代码。读的时候把每个模块
 * （findModuleFences 认得的：行首与列表项里的）整段换成一行占位：
 *
 *   [reading-module m1: 时间线 (react, code omitted)]
 *
 * id 按出现顺序 m1、m2…，只在这一次读写里有效；列表里的模块占位保留原缩进。写的时候按 id 把占位
 * 还原成原段，模型改别处时占位原样留着，模块就一个字节不变。
 */

import { findModuleFences, parseIndentedModuleFence } from '../wikiModuleFence.js';
import { pick } from './lang.js';
import { McpToolError, type McpUiLanguage } from './types.js';

export interface FoldedModule {
  /** 原段（含列表缩进），还原时原样放回 */
  raw: string;
  title: string;
  format: string;
}

/** 占位：`[reading-module m<数字>` 开头到行内第一个 `]` */
const PLACEHOLDER_RE = /\[reading-module (m\d+)[^\]\n]*\]/g;

function placeholderText(id: string, title: string, format: string): string {
  const safe = title.replace(/[\]\r\n]/g, ' ').trim();
  return `[reading-module ${id}: ${safe} (${format}, code omitted)]`;
}

/** 正文 → 模块折成占位的文本 + id 到原段的对照 */
export function collapseModules(body: string): { text: string; modules: Map<string, FoldedModule> } {
  const modules = new Map<string, FoldedModule>();
  let text = '';
  let from = 0;
  for (const fence of findModuleFences(body)) {
    const id = `m${modules.size + 1}`;
    const indent = /^ */.exec(fence.raw)![0];
    const attrs = parseIndentedModuleFence(fence.raw)?.attrs;
    const title = typeof attrs?.title === 'string' ? attrs.title : '';
    const format = typeof attrs?.format === 'string' ? attrs.format : 'unknown';
    modules.set(id, { raw: fence.raw, title, format });
    text += body.slice(from, fence.start) + indent + placeholderText(id, title, format);
    from = fence.end;
  }
  return { text: text + body.slice(from), modules };
}

/** 把原段的缩进换成占位所在行的缩进；缩进相同就原样放回 */
function reindent(raw: string, indent: string): string {
  const old = /^ */.exec(raw)![0].length;
  if (old === indent.length) return raw;
  return raw.split('\n').map(line => {
    const rest = line.slice(Math.min(old, /^ */.exec(line)![0].length));
    return rest ? indent + rest : rest;
  }).join('\n');
}

/** 文本里出现的占位 id（按出现顺序，可重复） */
export function placeholderIds(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER_RE)].map(match => match[1]);
}

/**
 * 占位 → 原段。占位要单独占一行（前面只能有空格缩进）；同一个 id 出现两次、id 不存在都拒绝。
 */
export function expandModules(text: string, modules: ReadonlyMap<string, FoldedModule>, lang: McpUiLanguage = 'zh'): string {
  const seen = new Set<string>();
  return text.replace(PLACEHOLDER_RE, (match, id: string, offset: number) => {
    const module = modules.get(id);
    if (!module) {
      throw new McpToolError(pick(lang, {
        zh: `正文里的占位「${match}」指向不存在的模块 ${id}。占位只能原样搬用这一页读出来的那几行；`
          + '新建模块要写完整的 reading-module 代码块，不要自己编占位。',
        en: `The placeholder "${match}" points to a module ${id} that does not exist. Placeholders can only be the lines read from this page, copied verbatim; `
          + 'to add a new module write a complete reading-module code block, do not make up placeholders.',
      }));
    }
    if (seen.has(id)) {
      throw new McpToolError(pick(lang, {
        zh: `模块占位 ${id}（${module.title}）在正文里出现了不止一次。一个模块只能放一处，删掉多余的那一行再试。`,
        en: `The module placeholder ${id} (${module.title}) appears more than once. A module can only be in one place; remove the extra line and try again.`,
      }));
    }
    seen.add(id);
    const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
    const indent = text.slice(lineStart, offset);
    const lineEnd = text.indexOf('\n', offset);
    const after = text.slice(offset + match.length, lineEnd === -1 ? text.length : lineEnd);
    if (!/^ *$/.test(indent) || after.trim()) {
      throw new McpToolError(pick(lang, {
        zh: `模块占位 ${id}（${module.title}）要单独占一行，前后不能接别的文字。把它放回自己的一行再试。`,
        en: `The module placeholder ${id} (${module.title}) must sit on a line of its own with no other text. Put it back on its own line and try again.`,
      }));
    }
    // 占位行的缩进已在文本里，原段从缩进之后接上
    return reindent(module.raw, indent).slice(indent.length);
  });
}

/** module 入参 → 占位 id（m1、M1、1 都认）；认不出返回空串 */
export function moduleId(raw: string): string {
  const m = /^m?(\d+)$/i.exec(raw.trim());
  return m ? `m${Number(m[1])}` : '';
}

/** 本页现有模块的清单：「m1「时间线」、m2「计数器」」 */
export function moduleListText(modules: ReadonlyMap<string, { title: string }>, lang: McpUiLanguage): string {
  if (modules.size === 0) return pick(lang, { zh: '这一页没有自定义模块。', en: 'This page has no custom modules.' });
  const items = [...modules].map(([id, module]) =>
    (module.title ? pick(lang, { zh: `${id}「${module.title}」`, en: `${id} "${module.title}"` }) : id));
  return pick(lang, {
    zh: `这一页的模块：${items.join('、')}。`,
    en: `Modules on this page: ${items.join(', ')}.`,
  });
}
