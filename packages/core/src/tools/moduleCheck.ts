/**
 * tools/moduleCheck.ts — 自定义模块源码写入前的编译检查，给 MCP 写入用（edit_page）；app 编译模块时也借
 * moduleImportPaths 判断要加载哪些按需运行时。
 *
 * react：用与 app 相同的 sucrase 参数转换一遍，语法错带行列；import / export-from / require 的路径逐个对
 * MODULE_ALLOWED_IMPORTS，动态 import()、远程 URL、CSS、相对路径各自报；照 sandbox 的规则判有没有可显示的
 * 导出组件。html：走 wikiModuleSpec 的共享规则。两种都查大小上限。
 *
 * 路径与导出靠 sucrase 的词法结果判（getFormattedTokens 是公开 API，表格第一列是每个 token 的行列），
 * 不用正则扫源码：字符串、注释、JSX 文本里的 `import(` 不能误报。
 *
 * sucrase 按需动态加载：app 启动时就会引入工具层（mcpBridgeService），静态引用会把它打进入口包。
 */

import type { Options } from 'sucrase';

import {
  MODULE_ACTION_PERMISSIONS,
  MODULE_ALLOWED_IMPORTS,
  MODULE_SOURCE_LIMIT,
  checkModuleHtml,
  moduleByteLength,
  normalizeModulePermissions,
  type ModulePermission,
} from '../wikiModuleSpec.js';
import { pick } from './lang.js';
import type { McpUiLanguage } from './types.js';

export type ModuleCheckKind =
  | 'too-large'
  | 'syntax'
  | 'import-not-allowed'
  | 'dynamic-import'
  | 'remote-import'
  | 'css-import'
  | 'relative-import'
  | 'no-export'
  | 'external-script'
  | 'inline-handler';

export interface ModuleCheckIssue {
  kind: ModuleCheckKind;
  /** 1 起算；整体性问题（大小、没有导出）没有行列 */
  line?: number;
  column?: number;
  /** 机器可读的细节：路径、导出名、编译器原话、标签片段、字节数 */
  detail: string;
}

/** 与 app 的 reactModuleCompiler 同一套转换参数 */
const SUCRASE_OPTIONS: Options = {
  transforms: ['typescript', 'jsx', 'imports'],
  jsxRuntime: 'automatic',
  production: true,
  keepUnusedImports: true,
  filePath: 'module.tsx',
};

interface Tok {
  label: string;
  text: string;
  line: number;
  column: number;
}

type Sucrase = typeof import('sucrase');

/** 每行行首的字符偏移 */
function lineStarts(code: string): number[] {
  const starts = [0];
  for (let i = 0; i < code.length; i += 1) if (code[i] === '\n') starts.push(i + 1);
  return starts;
}

/**
 * sucrase 的词法结果 → token 列表。表格每行以「行:列-行:列 标签」开头；原文列可能带换行（模板串、
 * JSX 文本），断出来的残行不以行列开头、或位置倒退，一律跳过。token 原文按行列从源码里切。
 */
function tokenize(code: string, getFormattedTokens: Sucrase['getFormattedTokens']): Tok[] {
  const starts = lineStarts(code);
  const offset = (line: number, column: number) => (starts[line - 1] ?? code.length) + column - 1;
  const tokens: Tok[] = [];
  let last = 0;
  for (const row of getFormattedTokens(code, SUCRASE_OPTIONS).split('\n').slice(1)) {
    const m = /^(\d+):(\d+)-(\d+):(\d+)\s+(\S+)/.exec(row);
    if (!m) continue;
    const start = offset(Number(m[1]), Number(m[2]));
    const end = offset(Number(m[3]), Number(m[4]));
    if (start < last || end < start) continue;
    last = end;
    if (m[5] === 'eof') break;
    tokens.push({ label: m[5], text: code.slice(start, end), line: Number(m[1]), column: Number(m[2]) });
  }
  return tokens;
}

/** 字符串 token 的值（模块路径不会有转义，去掉两头引号即可） */
const stringValue = (tok: Tok) => tok.text.slice(1, -1);

interface ImportRef {
  path: string;
  line: number;
  column: number;
  dynamic: boolean;
}

interface ExportFacts {
  hasDefault: boolean;
  /** 带不明导出名的 `export * from` */
  hasStar: boolean;
  names: string[];
  /** 大写开头、看起来是组件（函数 / 类 / 箭头函数，或 export { } 列出的名字） */
  components: string[];
}

/** 扫 token：收 import / export-from / require 的路径，记下导出了什么 */
function scanTokens(tokens: Tok[]): { imports: ImportRef[]; exports: ExportFacts } {
  const imports: ImportRef[] = [];
  const exports: ExportFacts = { hasDefault: false, hasStar: false, names: [], components: [] };
  const at = (i: number): Tok | undefined => tokens[i];
  const addExport = (name: string, component: boolean) => {
    if (name === 'default') { exports.hasDefault = true; return; }
    exports.names.push(name);
    if (component && /^[A-Z]/.test(name)) exports.components.push(name);
  };
  /** 从 i 起跳过名字、花括号、逗号、星号，返回随后的字符串 token 下标 */
  const sourceAfter = (i: number): number => {
    let j = i;
    while (at(j) && ['name', '{', '}', ',', '*', 'as', 'default'].includes(at(j)!.label)) j += 1;
    return at(j)?.label === 'string' ? j : -1;
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = at(i - 1);
    if (tok.label === 'import') {
      const next = at(i + 1);
      if (!next || next.label === '.') continue;
      if (next.label === '(') {
        const arg = at(i + 2);
        imports.push({
          path: arg?.label === 'string' ? stringValue(arg) : '',
          line: tok.line, column: tok.column, dynamic: true,
        });
        continue;
      }
      // import type X / import type { X } / import type * as X：整句是类型，运行时没有这条 import
      const after = at(i + 2);
      if (next.label === 'name' && next.text === 'type' && after
        && (after.label === '{' || after.label === '*' || (after.label === 'name' && after.text !== 'from'))) continue;
      const j = sourceAfter(i + 1);
      if (j !== -1) imports.push({ path: stringValue(tokens[j]), line: tokens[j].line, column: tokens[j].column, dynamic: false });
      continue;
    }
    if (tok.label === 'name' && tok.text === 'require' && prev?.label !== '.'
      && at(i + 1)?.label === '(' && at(i + 2)?.label === 'string') {
      const arg = tokens[i + 2];
      imports.push({ path: stringValue(arg), line: arg.line, column: arg.column, dynamic: false });
      continue;
    }
    if (tok.label !== 'export') continue;
    const next = at(i + 1);
    if (!next) continue;
    if (next.label === 'name' && (next.text === 'type' || next.text === 'interface' || next.text === 'declare')) continue;
    if (next.label === 'default') { exports.hasDefault = true; continue; }
    if (next.label === '*') {
      // export * from 'x' / export * as ns from 'x'
      let j = i + 2;
      if (at(j)?.text === 'as') {
        addExport(at(j + 1)?.text ?? '', false);
        j += 2;
      } else {
        exports.hasStar = true;
      }
      if (at(j)?.text === 'from' && at(j + 1)?.label === 'string') {
        imports.push({ path: stringValue(tokens[j + 1]), line: tokens[j + 1].line, column: tokens[j + 1].column, dynamic: false });
      }
      continue;
    }
    if (next.label === '{') {
      let j = i + 2;
      while (at(j) && at(j)!.label !== '}') {
        if (at(j)!.label === 'name' || at(j)!.label === 'default') {
          // A / A as B / A as default
          const local = at(j)!;
          if (at(j + 1)?.text === 'as' && at(j + 2)) {
            addExport(at(j + 2)!.text, true);
            j += 3;
          } else {
            if (local.text !== 'type') addExport(local.text, true);
            j += 1;
          }
          continue;
        }
        j += 1;
      }
      if (at(j + 1)?.text === 'from' && at(j + 2)?.label === 'string') {
        const src = tokens[j + 2];
        imports.push({ path: stringValue(src), line: src.line, column: src.column, dynamic: false });
      }
      continue;
    }
    // export async function F / export function F / export function* F
    let j = i + 1;
    if (at(j)?.label === 'name' && at(j)?.text === 'async') j += 1;
    if (at(j)?.label === 'name' && at(j)?.text === 'abstract') j += 1;
    if (at(j)?.label === 'function' || at(j)?.label === 'class') {
      j += 1;
      if (at(j)?.label === '*') j += 1;
      if (at(j)?.label === 'name') addExport(at(j)!.text, true);
      continue;
    }
    // export const F = () => … / function … / class …；其余值（数组、对象、memo(…)）不是函数组件
    if (['const', 'let', 'var'].includes(at(j)?.label ?? '') || (at(j)?.label === 'name' && at(j)?.text === 'let')) {
      const name = at(j + 1);
      if (name?.label !== 'name') continue;
      const init = at(j + 3);
      const component = at(j + 2)?.label === '=' && !!init && (
        init.label === 'function' || init.label === 'class' || init.label === '('
        || (init.label === 'name' && (init.text === 'async' || at(j + 4)?.label === '=>'))
      );
      addExport(name.text, component);
    }
  }
  return { imports, exports };
}

/** 一条 import 路径的问题种类；合法返回 null */
function importIssue(ref: ImportRef): ModuleCheckKind | null {
  if (ref.dynamic) return 'dynamic-import';
  const path = ref.path;
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) return 'remote-import';
  if (/\.(css|scss|sass|less|styl)(\?.*)?$/i.test(path)) return 'css-import';
  if (/^\.{0,2}\//.test(path)) return 'relative-import';
  return MODULE_ALLOWED_IMPORTS.includes(path) ? null : 'import-not-allowed';
}

/** 源码里静态 import / export-from / require 的路径（不含 import type）；源码有语法错误时由词法阶段抛出 */
export async function moduleImportPaths(source: string): Promise<string[]> {
  const { getFormattedTokens } = await import('sucrase');
  return scanTokens(tokenize(source, getFormattedTokens)).imports.filter(ref => !ref.dynamic).map(ref => ref.path);
}

async function checkReact(source: string): Promise<ModuleCheckIssue[]> {
  const { transform, getFormattedTokens } = await import('sucrase');
  try {
    transform(source, SUCRASE_OPTIONS);
  } catch (error) {
    const loc = (error as { loc?: { line?: number; column?: number } }).loc;
    const message = (error instanceof Error ? error.message : String(error))
      .replace(/^Error transforming [^:]*:\s*/, '')
      .replace(/\s*\(\d+:\d+\)$/, '');
    return [{ kind: 'syntax', line: loc?.line, column: loc?.column, detail: message }];
  }
  const { imports, exports } = scanTokens(tokenize(source, getFormattedTokens));
  const issues: ModuleCheckIssue[] = [];
  for (const ref of imports) {
    const kind = importIssue(ref);
    if (kind) issues.push({ kind, line: ref.line, column: ref.column, detail: ref.path });
  }
  // 同 sandbox 的 renderModule：default → Pattern → 唯一一个大写开头的函数导出
  const shown = exports.hasDefault || exports.names.includes('Pattern') || exports.hasStar
    || exports.components.length === 1;
  if (!shown) issues.push({ kind: 'no-export', detail: exports.components.join(', ') });
  return issues;
}

/**
 * 源码检查：format 是 react 按 JSX/TSX 查，其余按 HTML 查。返回全部问题（HTML 只报第一处），
 * 没问题返回空数组。
 */
export async function checkModuleSource(format: string, source: string): Promise<ModuleCheckIssue[]> {
  const bytes = moduleByteLength(source);
  if (bytes > MODULE_SOURCE_LIMIT) return [{ kind: 'too-large', detail: String(bytes) }];
  if (format === 'react') return checkReact(source);
  const issue = checkModuleHtml(source);
  if (!issue) return [];
  const before = source.slice(0, issue.offset).split('\n');
  return [{
    kind: issue.kind,
    line: before.length,
    column: before[before.length - 1].length + 1,
    detail: issue.detail,
  }];
}

/** 报错里最多列几条：多了模型也是一条条改 */
const ISSUE_MAX = 10;

function issueText(issue: ModuleCheckIssue, lang: McpUiLanguage): string {
  const d = issue.detail;
  // 规范在「交互模块写作规范」skill 里，没装 skill 的客户端只能靠这里：清单直接列出来
  const allowed = MODULE_ALLOWED_IMPORTS.join(', ');
  switch (issue.kind) {
    case 'too-large':
      return pick(lang, {
        zh: `源码 ${d} 字节，超过上限 ${MODULE_SOURCE_LIMIT / 1024}KB`,
        en: `the source is ${d} bytes, over the ${MODULE_SOURCE_LIMIT / 1024}KB limit`,
      });
    case 'syntax':
      return pick(lang, { zh: `语法错误：${d}`, en: `syntax error: ${d}` });
    case 'import-not-allowed':
      return pick(lang, {
        zh: `不能 import「${d}」：运行时只提供固定的几个包（${allowed}），需要的组件写在同一段代码里`,
        en: `cannot import "${d}": the runtime only provides a fixed set of packages (${allowed}); write what you need in the same code`,
      });
    case 'dynamic-import':
      return pick(lang, {
        zh: `不支持动态 import()${d ? `（「${d}」）` : ''}，改成文件顶部的静态 import`,
        en: `dynamic import()${d ? ` ("${d}")` : ''} is not supported; use a static import at the top`,
      });
    case 'remote-import':
      return pick(lang, {
        zh: `不能从网址 import（「${d}」）：模块运行在断网的沙箱里`,
        en: `cannot import from a URL ("${d}"): modules run in a sandbox with no network`,
      });
    case 'css-import':
      return pick(lang, {
        zh: `不能 import 样式文件（「${d}」）：样式用 Tailwind 类名或组件内的 style`,
        en: `cannot import a stylesheet ("${d}"): style with Tailwind classes or inline style`,
      });
    case 'relative-import':
      return pick(lang, {
        zh: `不能 import 相对路径（「${d}」）：模块只有这一段代码，辅助组件写在同一段里`,
        en: `cannot import a relative path ("${d}"): a module is a single piece of code; put helpers in it`,
      });
    case 'no-export':
      return pick(lang, {
        zh: d
          ? `大写开头的导出不止一个（${d}），不知道显示哪个：用 export default 或 export function Pattern() 指定`
          : '没有可显示的组件：用 export default 或 export function Pattern() 导出要显示的组件',
        en: d
          ? `more than one capitalized export (${d}), so it is unclear which to show: mark it with export default or export function Pattern()`
          : 'no component to show: export it with export default or export function Pattern()',
      });
    case 'external-script':
      return pick(lang, {
        zh: `不支持外部脚本或 ES module（${d}）：写成内联的普通 <script>`,
        en: `external scripts and ES modules are not supported (${d}); use a plain inline <script>`,
      });
    case 'inline-handler':
      return pick(lang, {
        zh: `不支持内联事件属性或 javascript: 链接（${d}）：在 <script> 里用 addEventListener`,
        en: `inline event attributes and javascript: links are not supported (${d}); use addEventListener in a <script>`,
      });
  }
}

/** 问题列表 → 给模型看的一段话（带行列），结尾指向写法规范 */
export function formatModuleIssues(label: string, issues: readonly ModuleCheckIssue[], lang: McpUiLanguage): string {
  const lines = issues.slice(0, ISSUE_MAX).map(issue => {
    const where = issue.line !== undefined
      ? pick(lang, { zh: `第 ${issue.line} 行第 ${issue.column ?? 1} 列：`, en: `line ${issue.line}, column ${issue.column ?? 1}: ` })
      : '';
    return `- ${where}${issueText(issue, lang)}`;
  });
  const more = issues.length > ISSUE_MAX
    ? [pick(lang, { zh: `- 另有 ${issues.length - ISSUE_MAX} 处同类问题`, en: `- ${issues.length - ISSUE_MAX} more` })]
    : [];
  return pick(lang, {
    zh: `模块${label}没通过编译检查，没有写入：\n`,
    en: `Module${label ? ` ${label}` : ''} failed the compile check and was not written:\n`,
  }) + [...lines, ...more].join('\n') + pick(lang, {
    zh: '\n改好再试；写法按「交互模块写作规范」skill 来。',
    en: '\nFix it and try again; follow the "interactive-modules" skill for how to write it.',
  });
}

// ── 调用 app 动作的自查（不阻断）──────────────────────────────────────────────

/** `callApp('x'` / `readingModule.call("x"` / `window.readingModule?.call(\`x\`` 里的动作名 */
const APP_CALL_RE = /\b(?:callApp|readingModule\s*\??\.\s*call)\s*\(\s*(['"`])([^'"`\n]+)\1/g;
/** 读写主题共享数据的 hook */
const TOPIC_DATA_HOOK_RE = /\buseTopicData\s*\(/;

export interface ModuleAppUse {
  /** 要用、却没在 permissions 里声明的权限（按 MODULE_PERMISSIONS 的顺序） */
  missing: ModulePermission[];
  /** 认不得的动作名 */
  unknown: string[];
  /** 用到了要权限的能力（或声明了权限），却没有 id：授权按 id 记 */
  needsId: boolean;
}

/**
 * 扫模块源码里调用的 app 动作与 useTopicData，对着围栏的 permissions / id 查缺什么。纯字符串扫描，
 * 动作名写成变量的扫不到（只是提醒，不阻断）。没有要提醒的返回 null。
 */
export function checkModuleAppUse(source: string, attrs: { permissions?: unknown; id?: unknown }): ModuleAppUse | null {
  const needed = new Set<ModulePermission>();
  const unknown: string[] = [];
  for (const m of source.matchAll(APP_CALL_RE)) {
    const name = m[2];
    if (!Object.prototype.hasOwnProperty.call(MODULE_ACTION_PERMISSIONS, name)) {
      if (!unknown.includes(name)) unknown.push(name);
      continue;
    }
    const permission = MODULE_ACTION_PERMISSIONS[name];
    if (permission) needed.add(permission);
  }
  if (TOPIC_DATA_HOOK_RE.test(source)) needed.add('data');
  const declared = normalizeModulePermissions(attrs.permissions);
  const missing = normalizeModulePermissions([...needed]).filter(permission => !declared.includes(permission));
  const hasId = typeof attrs.id === 'string' && attrs.id !== '';
  const needsId = !hasId && (needed.size > 0 || declared.length > 0);
  return missing.length > 0 || unknown.length > 0 || needsId ? { missing, unknown, needsId } : null;
}
