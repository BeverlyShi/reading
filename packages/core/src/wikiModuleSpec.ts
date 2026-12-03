/**
 * wikiModuleSpec.ts — 自定义模块（interactiveModule）运行时规范的单一事实源，app 与 MCP 工具共用。
 *
 * - MODULE_ALLOWED_IMPORTS：React 模块在 iframe 里能 import 的路径（app 的 reactModuleSandbox 常驻模块表
 *   加上 MODULE_ON_DEMAND 的按需名单必须与它一致，有测试钉死）。
 * - MODULE_ON_DEMAND：不进常驻运行时、按需加载的运行时包（如图表），源码 import 到才加载。
 * - 大小上限：单种源码、state、texts。
 * - HTML 格式的检查规则（checkModuleHtml）：纯字符串扫描，返回问题种类，文案由调用方各自翻。
 *
 * 这里不得引 sucrase、i18n 或 app 代码：app 的打包与 MCP 无头侧都会 import 它。
 */

/** React 模块运行时允许 import 的路径，顺序即给模型看的顺序 */
export const MODULE_ALLOWED_IMPORTS: readonly string[] = [
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'lucide-react',
  'sonner',
  'class-variance-authority',
  'clsx',
  'tailwind-merge',
  '@/lib/utils',
  '@/lib/module-state',
  '@/lib/reading-app',
  '@/components/plan',
  '@/components/ui/editable-text',
  '@/components/reui/timeline',
  'recharts',
  '@/components/ui/chart',
  '@/components/ui/table',
  '@/components/ui/button',
  '@/components/ui/card',
  '@/components/ui/badge',
  '@/components/ui/tabs',
  '@/components/ui/accordion',
  '@/components/ui/toggle',
  '@/components/ui/toggle-group',
  '@/components/ui/alert',
  '@/components/reui/stepper',
  '@/components/ui/input',
  '@/components/ui/dialog',
  '@/components/ui/alert-dialog',
  '@/components/ui/select',
  '@/components/ui/popover',
  '@/components/ui/tooltip',
  '@/components/ui/progress',
  '@/components/ui/scroll-area',
  '@/components/ui/separator',
  '@/components/ui/collapsible',
  '@/components/ui/dropdown-menu',
  '@/components/ui/context-menu',
  '@/components/ui/sheet',
  '@/components/ui/breadcrumb',
  '@/components/ui/attachment',
  '@/components/ui/command',
  '@/components/ui/sonner',
];

/** 按需运行时：键是运行时名（app 打成 /module-runtime/<名>.js），值是它提供的 import 路径 */
export const MODULE_ON_DEMAND: Readonly<Record<string, readonly string[]>> = {
  chart: ['recharts', '@/components/ui/chart'],
};

/** 一组 import 路径需要加载哪些按需运行时（按 MODULE_ON_DEMAND 的顺序） */
export function moduleRuntimesFor(imports: Iterable<string>): string[] {
  const used = new Set(imports);
  return Object.keys(MODULE_ON_DEMAND).filter(name => MODULE_ON_DEMAND[name].some(path => used.has(path)));
}

/** 单种源码（react 的 code、html 的 html）最多多少字节 */
export const MODULE_SOURCE_LIMIT = 512 * 1024;
/** state 序列化后最多多少字节 */
export const MODULE_STATE_LIMIT = 64 * 1024;
/** texts 序列化后最多多少字节 */
export const MODULE_TEXTS_LIMIT = 64 * 1024;

/** 模块属性的全部键：多出来的键节点存不下（app 会把整块当原样代码保管） */
export const MODULE_ATTR_KEYS: readonly string[] = ['version', 'title', 'html', 'format', 'code', 'state', 'texts', 'layout', 'width', 'component', 'id', 'permissions'];
export const MODULE_FORMATS: readonly string[] = ['html', 'react'];
export const MODULE_LAYOUTS: readonly string[] = ['block', 'left', 'right'];
/** 模块标题最多几个字 */
export const MODULE_TITLE_MAX = 120;
export const MODULE_WIDTH_MIN = 25;
export const MODULE_WIDTH_MAX = 100;
/** 组件 id 的字符集与长度：也用作「我的组件」的文件名，不许出现路径字符 */
export const MODULE_COMPONENT_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
/** 组件来源说明（如「时间线 v1」）最多几个字 */
export const MODULE_COMPONENT_BASE_MAX = 120;
/** 模块编号（围栏的 id）与主题共享数据名的字符集与长度：小写字母数字开头，之后可带 -，最多 40 个字符 */
export const MODULE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** 模块能声明的权限：本主题里新建页面与文件夹、读写本主题共享数据、请助手做事 */
export const MODULE_PERMISSIONS = ['files', 'data', 'assistant'] as const;
export type ModulePermission = typeof MODULE_PERMISSIONS[number];

/**
 * 模块能调用的 app 动作 → 要哪类权限（null = 不用）。动作名与权限的单一事实源：
 * app 的动作注册表（moduleActions.ts）、写入检查的回执提醒、技能文档的动作表都对着它（有测试钉死）。
 */
export const MODULE_ACTION_PERMISSIONS: Readonly<Record<string, ModulePermission | null>> = {
  'page.open': null,
  'data.read': 'data',
  'data.write': 'data',
  'data.patch': 'data',
  'files.createFolder': 'files',
  'files.createPage': 'files',
  'assistant.run': 'assistant',
  'assistant.chat': 'assistant',
  'assistant.open': 'assistant',
};

/** permissions 的规范形：只留认得的权限、去重、按 MODULE_PERMISSIONS 的顺序；不是数组当空 */
export function normalizeModulePermissions(value: unknown): ModulePermission[] {
  if (!Array.isArray(value)) return [];
  return MODULE_PERMISSIONS.filter(permission => value.includes(permission));
}

/** app 自带的学习组件：只引用它、不自己调 app 的模块不弹权限确认 */
export const PLAN_COMPONENTS_IMPORT = '@/components/plan';

/** 自己调 app 的写法：出现任何一个就不算自带组件（宁可多问一次） */
const SELF_CALL_PATTERNS: readonly RegExp[] = [
  /callApp/, /readingModule/, /useTopicData/, /@\/lib\/reading-app/, /postMessage/, /reading-module-v1/,
  /\bimport\s*\(/, /\brequire\s*\(/, /\beval\b/, /\bFunction\b/, /\bconstructor\b/,
  // 拿得到窗口、文档的全局名（属性访问 a.top、类名 top-0 不算）
  /(?<![.\w$-])(?:window|document|globalThis|self|parent|top|frames|opener)(?![\w$-])/,
];

/**
 * 模块是不是「只用自带学习组件」的标准写法：React 源码，import 只有 `@/components/plan`（可再有 `react`），
 * 且没有 callApp、readingModule、useTopicData、`@/lib/reading-app` 这类自己调 app 的写法。
 * 是就由 app 直接放行它声明的权限（不弹窗、不记授权）。认不出的 import 写法一律不算。
 */
export function isPlanOnlyModule(format: unknown, code: unknown): boolean {
  if (format !== 'react' || typeof code !== 'string' || !code.trim()) return false;
  if (SELF_CALL_PATTERNS.some(pattern => pattern.test(code))) return false;
  const specs: string[] = [];
  let imports = 0;
  const re = /\b(import|export)\b(?:\s*type\b)?(?:\s*[\w$*{}\s,]*?\s*\bfrom)?\s*(["'])([^"'\n]+)\2/g;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    specs.push(m[3]);
    if (m[1] === 'import') imports += 1;
  }
  // import 关键字个数对不上 = 有没认出来的 import 写法
  if ((code.match(/\bimport\b/g)?.length ?? 0) !== imports) return false;
  return specs.includes(PLAN_COMPONENTS_IMPORT) && specs.every(spec => spec === PLAN_COMPONENTS_IMPORT || spec === 'react');
}

/** 主题共享数据放在主题文件夹下的这个隐藏目录：`<主题>/.data/<名>.json` */
export const TOPIC_DATA_DIR = '.data';
/** 一份共享数据序列化后最多多少字节 */
export const TOPIC_DATA_LIMIT = 256 * 1024;

/** 一份共享数据的 rel；名字不合规返回 null */
export function topicDataRel(topicDir: string, name: string): string | null {
  return MODULE_ID_RE.test(name) && topicDir && !topicDir.includes('/') && !topicDir.startsWith('.')
    ? `${topicDir}/${TOPIC_DATA_DIR}/${name}.json` : null;
}

/** 这个 rel 是不是主题共享数据文件（`<主题>/.data/<名>.json`，名字合规），是就给出主题与名字 */
export function parseTopicDataRel(rel: string): { topic: string; name: string } | null {
  const segs = rel.split('/');
  if (segs.length !== 3 || segs[1] !== TOPIC_DATA_DIR || !segs[0] || segs[0].startsWith('.')) return null;
  const m = /^(.+)\.json$/.exec(segs[2]);
  return m && MODULE_ID_RE.test(m[1]) ? { topic: segs[0], name: m[1] } : null;
}

// ── 学习计划：一个主题里可以有几份，各装在一个计划文件夹里 ─────────────────────

/**
 * 计划登记表（主题共享数据）：`{ "plans": [{ "id": "agent-infra", "folder": "Agent Infra 学习" }] }`，folder 相对主题目录。
 * 计划文件夹名随便起（中文、空格都行），数据名按 id 取：`plan-<id>`、`progress-<id>`。
 */
export const PLAN_REGISTRY_DATA = 'plans';
/** 老结构（计划直接建在主题根）的两份数据 */
export const LEGACY_PLAN_DATA = 'plan';
export const LEGACY_PROGRESS_DATA = 'progress';
/** 计划 id：小写字母数字开头，可带 -，最多 30 个字符（`progress-<id>` 不超过数据名的 40） */
export const PLAN_ID_RE = /^[a-z0-9][a-z0-9-]{0,29}$/;

export interface PlanEntry {
  id: string;
  /** 计划文件夹，相对主题目录 */
  folder: string;
  /** 老计划正迁进这个文件夹、还没收尾（迁移中断后下次接着用它） */
  migrating?: boolean;
}

/** 一份计划的两份数据名 */
export function planDataNames(id: string): { plan: string; progress: string } {
  return { plan: `plan-${id}`, progress: `progress-${id}` };
}

/** 登记表里认得的计划：id 合规且不重复（重复只留第一条），folder 非空、没有 `.` / `..` / 隐藏段 */
export function parsePlanRegistry(value: unknown): PlanEntry[] {
  const list = value && typeof value === 'object' && !Array.isArray(value) ? (value as { plans?: unknown }).plans : null;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: PlanEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const { id, folder, migrating } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !PLAN_ID_RE.test(id) || seen.has(id) || typeof folder !== 'string') continue;
    const clean = folder.trim().replace(/^\/+|\/+$/g, '');
    if (!clean || clean.split('/').some(seg => !seg.trim() || seg === '.' || seg === '..' || seg.startsWith('.'))) continue;
    seen.add(id);
    out.push(migrating === true ? { id, folder: clean, migrating: true } : { id, folder: clean });
  }
  return out;
}

/**
 * 页面属于哪份计划：从页面所在目录往上找到的第一个计划文件夹（登记过的里面最深的那个）。
 * page 相对 wiki 根（`主题/…`），不分大小写；不在任何计划文件夹里返回 null。
 */
export function planOfPage(plans: readonly PlanEntry[], page: string, topic: string): PlanEntry | null {
  const prefix = `${topic}/`.toLowerCase();
  const here = page.toLowerCase();
  if (!topic || !here.startsWith(prefix)) return null;
  const inTopic = here.slice(prefix.length);
  let best: PlanEntry | null = null;
  for (const plan of plans) {
    const folder = plan.folder.toLowerCase();
    if (inTopic.startsWith(`${folder}/`) && (!best || folder.length > best.folder.length)) best = plan;
  }
  return best;
}

/** 模块来自组件库的哪个组件、哪一版；base 是它从哪个内置组件改来的（给人看的说明） */
export interface ModuleComponentRef {
  id: string;
  version: number;
  base?: string;
}

/** component 属性的取值：id 合字符集、version 是 ≥1 的整数、base 可缺省，不许有别的键 */
export function isModuleComponentRef(value: unknown): value is ModuleComponentRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  if (Object.keys(ref).some(key => key !== 'id' && key !== 'version' && key !== 'base')) return false;
  if (typeof ref.id !== 'string' || !MODULE_COMPONENT_ID_RE.test(ref.id)) return false;
  if (typeof ref.version !== 'number' || !Number.isInteger(ref.version) || ref.version < 1) return false;
  if (ref.base !== undefined && (typeof ref.base !== 'string' || ref.base.length > MODULE_COMPONENT_BASE_MAX)) return false;
  return true;
}

/** 源码的 UTF-8 字节数 */
export function moduleByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export type ModuleHtmlIssueKind = 'too-large' | 'external-script' | 'inline-handler';

export interface ModuleHtmlIssue {
  kind: ModuleHtmlIssueKind;
  /** 问题所在的字符偏移（too-large 为 0） */
  offset: number;
  /** 出问题的标签或属性原文片段（截短），too-large 为字节数 */
  detail: string;
}

/** 经典脚本能接受的 type（空 type 也算） */
const SCRIPT_TYPES = ['text/javascript', 'application/javascript', 'application/json'];

/** 内容按纯文本解析、里面不认标签的元素 */
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes']);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n', nbsp: ' ',
};

/** 属性值里的字符引用解码（浏览器解析时会解，`&#106;avascript:` 也要认得出） */
function decodeEntities(value: string): string {
  return value.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));?/g, (match, dec?: string, hex?: string, name?: string) => {
    if (dec) return String.fromCodePoint(Math.min(Number(dec), 0x10ffff));
    if (hex) return String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff));
    return NAMED_ENTITIES[name!.toLowerCase()] ?? match;
  });
}

/** 标签内的一个属性：名字 + 可选的 = 值（双引号 / 单引号 / 不带引号） */
const ATTR_RE = /[\s/]*([^\s/>"'=][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y;

/**
 * HTML 模块的检查：不收外部脚本与 ES module（`<script src>`、type 不是经典脚本 / JSON），
 * 不收内联事件属性（on*）与 `javascript:` 值。只报第一处——app 拿它直接报错，MCP 也只需一处就能改。
 * 按浏览器的解析口径扫：跳过注释、`<script>` / `<style>` 等纯文本元素的内容，属性值先解字符引用。
 */
export function checkModuleHtml(html: string): ModuleHtmlIssue | null {
  const bytes = moduleByteLength(html);
  if (bytes > MODULE_SOURCE_LIMIT) return { kind: 'too-large', offset: 0, detail: String(bytes) };
  let at = 0;
  while (at < html.length) {
    const lt = html.indexOf('<', at);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      at = end === -1 ? html.length : end + 3;
      continue;
    }
    const tag = /^<([a-zA-Z][^\s/>]*)/.exec(html.slice(lt, lt + 64));
    if (!tag) {
      // 闭标签、<!doctype>、<?…> 这类：跳到 > 为止；落单的 < 就是文字
      if (/^<[/!?]/.test(html.slice(lt, lt + 2))) {
        const end = html.indexOf('>', lt);
        at = end === -1 ? html.length : end + 1;
      } else {
        at = lt + 1;
      }
      continue;
    }
    const name = tag[1].toLowerCase();
    let pos = lt + tag[0].length;
    const attrs: Array<{ name: string; value: string; at: number }> = [];
    while (pos < html.length) {
      ATTR_RE.lastIndex = pos;
      const attr = ATTR_RE.exec(html);
      if (!attr || attr[0].length === 0) break;
      const value = attr[2] ?? attr[3] ?? attr[4] ?? '';
      const lead = attr[0].length - attr[0].replace(/^[\s/]+/, '').length;
      attrs.push({ name: attr[1].toLowerCase(), value: decodeEntities(value), at: pos + lead });
      pos += attr[0].length;
    }
    const close = html.indexOf('>', pos);
    const tagEnd = close === -1 ? html.length : close + 1;
    const snippet = html.slice(lt, Math.min(tagEnd, lt + 120));
    if (name === 'script') {
      const type = attrs.find(item => item.name === 'type')?.value;
      if (attrs.some(item => item.name === 'src') || (type && !SCRIPT_TYPES.includes(type))) {
        return { kind: 'external-script', offset: lt, detail: snippet };
      }
    }
    for (const item of attrs) {
      if (/^on/i.test(item.name) || /^\s*javascript:/i.test(item.value)) {
        return { kind: 'inline-handler', offset: item.at, detail: snippet };
      }
    }
    at = tagEnd;
    if (RAW_TEXT_TAGS.has(name)) {
      const end = new RegExp(`</${name}[\\s/>]`, 'i').exec(html.slice(at));
      at = end ? at + end.index : html.length;
    }
  }
  return null;
}

/** 只接受有限大小的纯 JSON 对象：不收循环结构、非有限数字、undefined / 函数、类实例 */
export function isModuleJsonObject(value: unknown, limit = MODULE_STATE_LIMIT): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    const json = JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('number');
      if (['undefined', 'function', 'symbol', 'bigint'].includes(typeof item)) throw new Error('json');
      if (item && typeof item === 'object' && !Array.isArray(item)
        && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) throw new Error('object');
      return item;
    });
    return moduleByteLength(json) <= limit;
  } catch { return false; }
}

/** texts：值全是字符串的 JSON 对象，不超上限 */
export function isModuleTextsObject(value: unknown): value is Record<string, string> {
  return isModuleJsonObject(value, MODULE_TEXTS_LIMIT) && Object.values(value).every(text => typeof text === 'string');
}

export type ModuleAttrField = 'version' | 'format' | 'code' | 'html' | 'title' | 'state' | 'texts' | 'layout' | 'width' | 'component' | 'id' | 'permissions';

/**
 * 模块属性的取值校验：返回第一个不合法的字段，全部合法返回 null。缺省的字段不查（节点有默认值）。
 * app 的 validateModuleAttrs 与 MCP 写入共用这一套。
 */
export function moduleAttrIssue(attrs: Record<string, unknown>): ModuleAttrField | null {
  const tooLarge = (text: unknown) => typeof text !== 'string' || moduleByteLength(text) > MODULE_SOURCE_LIMIT;
  if ((attrs.version ?? 1) !== 1) return 'version';
  if (attrs.format !== undefined && (typeof attrs.format !== 'string' || !MODULE_FORMATS.includes(attrs.format))) return 'format';
  if (attrs.code !== undefined && tooLarge(attrs.code)) return 'code';
  if (attrs.html !== undefined && tooLarge(attrs.html)) return 'html';
  if (attrs.title !== undefined && (typeof attrs.title !== 'string' || attrs.title.length > MODULE_TITLE_MAX)) return 'title';
  if (attrs.state !== undefined && !isModuleJsonObject(attrs.state)) return 'state';
  if (attrs.texts !== undefined && !isModuleTextsObject(attrs.texts)) return 'texts';
  if (attrs.layout !== undefined && !MODULE_LAYOUTS.includes(String(attrs.layout))) return 'layout';
  if (attrs.width !== undefined && (typeof attrs.width !== 'number' || !Number.isFinite(attrs.width)
    || attrs.width < MODULE_WIDTH_MIN || attrs.width > MODULE_WIDTH_MAX)) return 'width';
  if (attrs.component !== undefined && attrs.component !== null && !isModuleComponentRef(attrs.component)) return 'component';
  if (attrs.id !== undefined && attrs.id !== null && (typeof attrs.id !== 'string' || !MODULE_ID_RE.test(attrs.id))) return 'id';
  // 认不得的权限名不算错（解析与序列化时丢掉），形状不对才算
  if (attrs.permissions !== undefined && (!Array.isArray(attrs.permissions) || attrs.permissions.length > 16
    || attrs.permissions.some(item => typeof item !== 'string'))) return 'permissions';
  return null;
}

/** 属性里 MODULE_ATTR_KEYS 以外的键 */
export function unknownModuleAttrKeys(attrs: Record<string, unknown>): string[] {
  return Object.keys(attrs).filter(key => !MODULE_ATTR_KEYS.includes(key));
}
