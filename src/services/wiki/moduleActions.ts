/**
 * moduleActions — 模块调用 app 动作的注册表与分发（学习路线 · 批 0）。
 *
 * 模块在 iframe 里 `readingModule.call(action, params)`，宿主（InteractiveModuleFrame）验过来源与会话后交给这里。
 * 每个动作声明要哪类权限（null = 不用），给确认框的说明（describe）和执行体（run）；这份清单之后也用来生成技能文档里的动作表。
 *
 * 拒绝规则（按顺序）：未注册的动作；同一模块同一动作 10 秒内超过 20 次；权限没在模块的 permissions 里声明；
 * 页面不在主题里（要权限的动作）；只读页面里的写动作；第一次用这类权限问用户，被拒绝（本次会话不再问，直接拒）。
 * 错误一律是给人看的短句（ModuleCallError），模块可以原样展示。
 */
import i18n from '@/i18n';
import { MODULE_ID_RE, type ModulePermission } from '@reading/core/wikiModuleSpec';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import {
  denyModulePermissionForSession,
  grantModulePermission,
  isModulePermissionDeniedForSession,
  loadModuleGrants,
  moduleGrantKey,
} from './modulePermissions';
import { isTopicDataValue, readTopicData, writeTopicData } from './topicData';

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
  /** 页面只读：写动作一律拒绝 */
  readOnly: boolean;
  /** 打开一页（与正文里点链接同一条路） */
  openPage: (rel: string) => void;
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

/** 给模块看的拒绝 / 失败原因 */
export class ModuleCallError extends Error {}

type CallErrorKey = 'unknownAction' | 'notDeclared' | 'notInTopic' | 'rateLimited' | 'readOnly' | 'denied'
  | 'badPath' | 'pageNotFound' | 'badName' | 'badValue' | 'failed';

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

/**
 * 相对主题目录的页面路径 → 页面 rel：不许 `..` / `.` 段、绝对路径、反斜杠、隐藏项；没写 .md 补上。
 * 不合法返回 null。
 */
export function topicPageRel(topic: string, path: string): string | null {
  const trimmed = path.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('\\') || /^[A-Za-z]:/.test(trimmed)) return null;
  const segs = trimmed.split('/');
  if (segs.some(seg => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) return null;
  const rel = `${topic}/${segs.join('/')}`;
  return /\.md$/i.test(rel) ? rel : `${rel}.md`;
}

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
      ctx.openPage(rel);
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
}

export interface ModuleCallerDeps {
  /** 第一次用某类权限时问用户：允许返回 true */
  ask: (request: ModulePermissionRequest) => Promise<boolean>;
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
    const key = moduleGrantKey(ctx.page, ctx.id, ctx.title);
    if ((await loadModuleGrants(key)).has(permission)) return;
    if (isModulePermissionDeniedForSession(key, permission)) fail('denied');
    const askKey = `${key}\n${permission}`;
    let pending = asking.get(askKey);
    if (!pending) {
      pending = deps.ask({ permission, title: ctx.title, action: action.describe(params) }).then(async allowed => {
        if (allowed) await grantModulePermission(key, permission);
        else denyModulePermissionForSession(key, permission);
        return allowed;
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
    if (action.permission && !ctx.permissions.includes(action.permission)) {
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
