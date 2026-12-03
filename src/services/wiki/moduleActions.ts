/**
 * moduleActions — 模块调用 app 动作的注册表与分发（学习路线 · 批 0）。
 *
 * 模块在 iframe 里 `readingModule.call(action, params)`，宿主（InteractiveModuleFrame）验过来源与会话后交给这里。
 * 每个动作声明要哪类权限（null = 不用），给确认框的说明（describe）和执行体（run）；这份清单之后也用来生成技能文档里的动作表。
 *
 * 拒绝规则（按顺序）：未注册的动作；同一模块同一动作 10 秒内超过 20 次；权限没在模块的 permissions 里声明；
 * 页面不在主题里（要权限的动作）；只读页面里的写动作；第一次用这类权限问用户，被拒绝（本次会话不再问，直接拒）。
 * 放行顺序：只用自带学习组件的模块（isPlanOnlyModule）→ 本模块授权 → 主题授权 → 本次会话拒绝过 → 问用户。
 * 错误一律是给人看的短句（ModuleCallError），模块可以原样展示。
 */
import i18n from '@/i18n';
import { countModuleFenceOpens, findModuleFences, parseIndentedModuleFence } from '@reading/core/wikiModuleFence';
import {
  isPlanOnlyModule,
  MODULE_ID_RE,
  moduleAttrIssue,
  unknownModuleAttrKeys,
  type ModulePermission,
} from '@reading/core/wikiModuleSpec';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import {
  denyModulePermissionForSession,
  grantModulePermission,
  grantTopicPermission,
  isModulePermissionDeniedForSession,
  loadModuleGrants,
  loadTopicGrants,
  moduleGrantKey,
} from './modulePermissions';
import { ModuleCallError } from './moduleCallError';
import { assistantRunAction } from './moduleAssistantAction';
import { assistantChatAction, assistantOpenAction } from './moduleChatAction';
import { isTopicDataValue, readTopicData, updateTopicData, writeTopicData } from './topicData';

/** 一次调用时模块所在的位置与声明 */
export interface ModuleCallContext {
  /** wiki 根；没选根为 null */
  root: string | null;
  /** 模块所在页面的 rel */
  page: string;
  /** 页面所属的主题目录；不在主题里为 null */
  topic: string | null;
  id: string | null;
  title: string;
  permissions: readonly ModulePermission[];
  /** 模块源码：只用自带学习组件的模块直接放行（不给就当不是） */
  format?: 'html' | 'react';
  code?: string;
  /** 页面只读：写动作一律拒绝 */
  readOnly: boolean;
  /** 打开一页（与正文里点链接同一条路） */
  openPage: (rel: string, opts?: { beside?: boolean }) => void;
}

export type ModuleActionParams = Record<string, unknown>;

export interface ModuleAction {
  name: string;
  permission: ModulePermission | null;
  /** 会改盘：只读页面里拒绝 */
  writes: boolean;
  /** 给确认框的说明（已翻译） */
  describe: (params: ModuleActionParams) => string;
  run: (ctx: ModuleCallContext, params: ModuleActionParams) => Promise<unknown>;
}

export { ModuleCallError };

type CallErrorKey = 'unknownAction' | 'notDeclared' | 'notInTopic' | 'rateLimited' | 'readOnly' | 'denied'
  | 'badPath' | 'badFolderPath' | 'pageNotFound' | 'badName' | 'badValue' | 'exists' | 'badMarkdown' | 'brokenModule'
  | 'badModule' | 'failed';

const fail = (key: CallErrorKey, options: Record<string, unknown> = {}): never => {
  throw new ModuleCallError(i18n.t(`editor:module.call.${key}`, options));
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function topicRoot(ctx: ModuleCallContext): { root: string; topic: string } {
  if (!ctx.root || !ctx.topic) return fail('notInTopic');
  return { root: ctx.root, topic: ctx.topic };
}

function dataName(params: ModuleActionParams): string {
  const name = params.name;
  if (typeof name !== 'string' || !MODULE_ID_RE.test(name)) return fail('badName');
  return name;
}

/** 相对主题目录的路径 → 各段：不许 `..` / `.` 段、绝对路径、反斜杠、隐藏项。不合法返回 null */
function topicPathSegs(path: string): string[] | null {
  const trimmed = path.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('\\') || /^[A-Za-z]:/.test(trimmed)) return null;
  const segs = trimmed.split('/');
  if (segs.some(seg => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) return null;
  return segs;
}

/**
 * 相对主题目录的页面路径 → 页面 rel：不许 `..` / `.` 段、绝对路径、反斜杠、隐藏项；没写 .md 补上。
 * 不合法返回 null。
 */
export function topicPageRel(topic: string, path: string): string | null {
  const segs = topicPathSegs(path);
  if (!segs) return null;
  const rel = `${topic}/${segs.join('/')}`;
  return /\.md$/i.test(rel) ? rel : `${rel}.md`;
}

/** 相对主题目录的文件夹路径 → 文件夹 rel：规则同 topicPageRel，不补 .md。不合法返回 null */
export function topicFolderRel(topic: string, path: string): string | null {
  const segs = topicPathSegs(path.trim().replace(/\/+$/, ''));
  return segs ? `${topic}/${segs.join('/')}` : null;
}

/** rel 去掉主题目录那一段：回给模块的路径相对主题 */
const inTopic = (topic: string, rel: string) => rel.slice(topic.length + 1);

/** 新路径的每一段都要是合法的文件名（同左栏新建：不许 / \ : * ? " < > |、不许 . 开头） */
async function checkNames(topic: string, rel: string, page: boolean): Promise<void> {
  const { isValidTopicTitle, titleRuleMessage } = await import('@/services/topics/createTopic');
  const segs = inTopic(topic, rel).split('/');
  if (page) segs[segs.length - 1] = segs[segs.length - 1].replace(/\.md$/i, '');
  if (segs.some(seg => !isValidTopicTitle(seg))) throw new ModuleCallError(titleRuleMessage());
}

/** 盘上（文件树、索引）已占用的路径，小写 */
async function takenRels(): Promise<Set<string>> {
  const { useWikiStore } = await import('@/stores/wikiStore');
  const tree = useWikiStore.getState().tree ?? [];
  return new Set([
    ...tree.map(entry => entry.relPath.toLowerCase()),
    ...[...useWikiIndexStore.getState().index.byRel.keys()].map(rel => rel.toLowerCase()),
  ]);
}

/** 新建之后刷新文件树与全库索引（新文件进不了单页增量），同 app 内新建页面那几个入口 */
async function refreshWikiViews(): Promise<void> {
  const { useWikiStore } = await import('@/stores/wikiStore');
  await useWikiStore.getState().refreshTree();
  await useWikiIndexStore.getState().refresh();
}

/**
 * 新页面正文里的模块代码块：结构（JSON 解析得了、闭围栏对得上）、属性取值、编译检查，同助手写页面的那套。
 * 返回第一处问题（给模块看的短句），没问题返回 null。
 */
export async function moduleMarkdownProblem(markdown: string): Promise<string | null> {
  const fences = findModuleFences(markdown);
  const parsed = fences.map(fence => parseIndentedModuleFence(fence.raw)?.attrs);
  if (parsed.some(attrs => !attrs) || countModuleFenceOpens(markdown) > fences.length) {
    return i18n.t('editor:module.call.brokenModule');
  }
  const { checkModuleSource } = await import('@reading/core/tools/moduleCheck');
  for (const attrs of parsed) {
    const title = typeof attrs!.title === 'string' ? attrs!.title : '';
    const bad = (reason: string) => i18n.t('editor:module.call.badModule', { title, reason });
    const unknown = unknownModuleAttrKeys(attrs!);
    if (unknown.length > 0) return bad(unknown.join(', '));
    if (moduleAttrIssue(attrs!)) {
      // 字段的说法与编辑器里一致（validateModuleAttrs 翻好的文案）
      const { validateModuleAttrs } = await import('./interactiveModule');
      try { validateModuleAttrs(attrs!); } catch (e) { return bad(e instanceof Error ? e.message : String(e)); }
    }
    const format = attrs!.format === 'react' ? 'react' : 'html';
    const source = format === 'react' ? attrs!.code : attrs!.html;
    const [issue] = await checkModuleSource(format, typeof source === 'string' ? source : '');
    if (issue) return bad(`${issue.line !== undefined ? `${issue.line}:${issue.column ?? 1} ` : ''}${issue.kind} ${issue.detail}`.trim());
  }
  return null;
}

/** files.createPage 的 unique：最多试到「 <n+1>」 */
const UNIQUE_PAGE_TRIES = 20;

export const MODULE_ACTIONS: readonly ModuleAction[] = [
  {
    name: 'page.open',
    permission: null,
    writes: false,
    describe: params => i18n.t('editor:module.action.pageOpen', { path: text(params.path) }),
    run: async (ctx, params) => {
      if (!ctx.topic) return fail('notInTopic');
      const rel = typeof params.path === 'string' ? topicPageRel(ctx.topic, params.path) : null;
      if (!rel) return fail('badPath');
      if (!useWikiIndexStore.getState().index.byRel.has(rel)) return fail('pageNotFound', { path: text(params.path) });
      // beside：在另一栏打开（单元页留在原地，作答页开在右边）；窗口太窄放不下两栏就开新标签
      ctx.openPage(rel, params.beside === true ? { beside: true } : undefined);
      return null;
    },
  },
  {
    name: 'data.read',
    permission: 'data',
    writes: false,
    describe: params => i18n.t('editor:module.action.dataRead', { name: text(params.name) }),
    run: async (ctx, params) => {
      const name = dataName(params);
      const { root, topic } = topicRoot(ctx);
      return await readTopicData(root, topic, name);
    },
  },
  {
    name: 'data.write',
    permission: 'data',
    writes: true,
    describe: params => i18n.t('editor:module.action.dataWrite', { name: text(params.name) }),
    run: async (ctx, params) => {
      const name = dataName(params);
      if (!isTopicDataValue(params.value)) return fail('badValue');
      const { root, topic } = topicRoot(ctx);
      await writeTopicData(root, topic, name, params.value);
      return null;
    },
  },
  {
    // 只改几个顶层键：在盘上那份的基础上合并（和 app 别处的写入同一个串行队列），值为 null 的键删掉。
    // 几个地方同时写同一份数据（模块、助手交回的结果）时不会互相盖掉
    name: 'data.patch',
    permission: 'data',
    writes: true,
    describe: params => i18n.t('editor:module.action.dataWrite', { name: text(params.name) }),
    run: async (ctx, params) => {
      const name = dataName(params);
      const values = params.values;
      if (!isTopicDataValue(values) || Object.keys(values).some(key => key === '__proto__')) return fail('badValue');
      const { root, topic } = topicRoot(ctx);
      const next = await updateTopicData(root, topic, name, current => {
        const merged: Record<string, unknown> = { ...(current ?? {}) };
        for (const [key, value] of Object.entries(values)) {
          if (value === null) delete merged[key];
          else merged[key] = value;
        }
        return merged;
      });
      return next ?? null;
    },
  },
  {
    name: 'files.createFolder',
    permission: 'files',
    writes: true,
    describe: params => i18n.t('editor:module.action.filesCreateFolder', { path: text(params.path) }),
    run: async (ctx, params) => {
      const { root, topic } = topicRoot(ctx);
      const rel = typeof params.path === 'string' ? topicFolderRel(topic, params.path) : null;
      if (!rel) return fail('badFolderPath');
      await checkNames(topic, rel, false);
      if ((await takenRels()).has(rel.toLowerCase())) {
        // reuse：已有同名文件夹就直接用（计划组件建单元文件夹时，用户可能已经自己建过）
        if (params.reuse === true) return { path: inTopic(topic, rel), existed: true };
        return fail('exists', { path: inTopic(topic, rel) });
      }
      const { makeFolder } = await import('@/services/topics/topicFileOps');
      const at = rel.lastIndexOf('/');
      // 中间缺的文件夹由建目录那一步一并补上
      await makeFolder(root, rel.slice(0, at), rel.slice(at + 1), { exact: true });
      await refreshWikiViews();
      return { path: inTopic(topic, rel) };
    },
  },
  {
    name: 'files.createPage',
    permission: 'files',
    writes: true,
    describe: params => i18n.t('editor:module.action.filesCreatePage', { path: text(params.path) }),
    run: async (ctx, params) => {
      const { root, topic } = topicRoot(ctx);
      const wanted = typeof params.path === 'string' ? topicPageRel(topic, params.path) : null;
      if (!wanted) return fail('badPath');
      const markdown = params.markdown ?? '';
      if (typeof markdown !== 'string') return fail('badMarkdown');
      await checkNames(topic, wanted, true);
      // 页面标题全库唯一（[[链接]] 按标题找页），同名的页在别的主题里也算占用。
      // unique：名字被占了就在后面加「 2」「 3」…换一个（计划组件建单元页、作答页用），返回实际建在哪
      const titles = new Set([...useWikiIndexStore.getState().index.byRel.values()].map(page => page.title.toLowerCase()));
      const taken = await takenRels();
      const free = (rel: string) => !titles.has(rel.slice(rel.lastIndexOf('/') + 1).replace(/\.md$/i, '').toLowerCase()) && !taken.has(rel.toLowerCase());
      let rel = wanted;
      if (!free(rel) && params.unique === true) {
        const base = wanted.replace(/\.md$/i, '');
        rel = Array.from({ length: UNIQUE_PAGE_TRIES }, (_, i) => `${base} ${i + 2}.md`).find(free) ?? wanted;
      }
      if (!free(rel)) return fail('exists', { path: inTopic(topic, wanted) });
      const problem = await moduleMarkdownProblem(markdown);
      if (problem) throw new ModuleCallError(problem);
      const [{ createFile, ensureDir }, { folderOutputFileContent }] = await Promise.all([
        import('./wikiService'),
        import('@/services/topics/createOutput'),
      ]);
      await ensureDir(root, rel.slice(0, rel.lastIndexOf('/')));
      // 页头同左栏「新建页面」（新布局只记 created_at）；不记「用户写的」，同助手建页，归属交给对账
      const body = markdown.trim() ? `${markdown.trim()}\n` : '';
      await createFile(root, rel, folderOutputFileContent() + body);
      await refreshWikiViews();
      return { path: inTopic(topic, rel) };
    },
  },
  assistantRunAction,
  assistantChatAction,
  assistantOpenAction,
];

export function findModuleAction(name: string): ModuleAction | undefined {
  return MODULE_ACTIONS.find(action => action.name === name);
}

/** 限流：同一模块同一动作在这么长的窗口里最多这么多次 */
export const MODULE_CALL_WINDOW_MS = 10_000;
export const MODULE_CALL_LIMIT = 20;

export interface ModulePermissionRequest {
  permission: ModulePermission;
  /** 模块标题 */
  title: string;
  /** 这次要做的事（describe 的结果） */
  action: string;
  /** 页面所属的主题目录；为 null 时确认框不给「本主题都允许」 */
  topic: string | null;
}

/** 用户的回答：allowTopic = 勾了「这个主题里的其他模块也允许」（只在允许时算数） */
export interface ModulePermissionAnswer {
  allowed: boolean;
  allowTopic?: boolean;
}

export interface ModuleCallerDeps {
  /** 第一次用某类权限时问用户：允许返回 true（或带上是否整个主题都允许） */
  ask: (request: ModulePermissionRequest) => Promise<boolean | ModulePermissionAnswer>;
  now?: () => number;
  /** 测试注入：默认是 MODULE_ACTIONS */
  actions?: readonly ModuleAction[];
}

export type ModuleCaller = (ctx: ModuleCallContext, action: string, params: unknown) => Promise<unknown>;

/** 一个模块（一个 iframe）一个调用器：限流与「正在问」的状态各管各的 */
export function createModuleCaller(deps: ModuleCallerDeps): ModuleCaller {
  const now = deps.now ?? Date.now;
  const actions = deps.actions ?? MODULE_ACTIONS;
  const recent = new Map<string, number[]>();
  const asking = new Map<string, Promise<boolean>>();

  const ensurePermission = async (ctx: ModuleCallContext, action: ModuleAction, params: ModuleActionParams) => {
    const permission = action.permission;
    if (!permission) return;
    if (isPlanOnlyModule(ctx.format, ctx.code)) return;
    const key = moduleGrantKey(ctx.page, ctx.id, ctx.title);
    if ((await loadModuleGrants(key)).has(permission)) return;
    const topic = ctx.topic;
    if (topic && (await loadTopicGrants(topic)).has(permission)) return;
    if (isModulePermissionDeniedForSession(key, permission)) fail('denied');
    const askKey = `${key}\n${permission}`;
    let pending = asking.get(askKey);
    if (!pending) {
      pending = deps.ask({ permission, title: ctx.title, action: action.describe(params), topic }).then(async reply => {
        const answer = typeof reply === 'boolean' ? { allowed: reply } : reply;
        if (answer.allowed) {
          await grantModulePermission(key, permission);
          if (answer.allowTopic && topic) await grantTopicPermission(topic, permission);
        } else {
          denyModulePermissionForSession(key, permission);
        }
        return answer.allowed;
      }).finally(() => asking.delete(askKey));
      asking.set(askKey, pending);
    }
    if (!await pending) fail('denied');
  };

  return async (ctx, name, rawParams) => {
    const action = actions.find(item => item.name === name);
    if (!action) return fail('unknownAction', { action: name });
    const at = now();
    const times = (recent.get(name) ?? []).filter(time => at - time < MODULE_CALL_WINDOW_MS);
    if (times.length >= MODULE_CALL_LIMIT) {
      recent.set(name, times);
      return fail('rateLimited');
    }
    recent.set(name, [...times, at]);
    // 只用自带学习组件的模块是 app 自己的代码，调什么由组件决定：不看它声明了哪些权限（老学习指南的声明可能不全）
    if (action.permission && !ctx.permissions.includes(action.permission) && !isPlanOnlyModule(ctx.format, ctx.code)) {
      return fail('notDeclared', { permission: action.permission, action: name });
    }
    if (action.permission && !ctx.topic) return fail('notInTopic');
    if (action.writes && ctx.readOnly) return fail('readOnly');
    const params: ModuleActionParams = rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)
      ? rawParams as ModuleActionParams : {};
    await ensurePermission(ctx, action, params);
    try {
      return await action.run(ctx, params);
    } catch (e) {
      if (e instanceof ModuleCallError) throw e;
      return fail('failed', { message: e instanceof Error ? e.message : String(e) });
    }
  };
}
