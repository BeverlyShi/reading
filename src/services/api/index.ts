/**
 * 界面侧的 ApiClient 单例（见 docs/architecture/backend-api.md §9、knowledge-service.md）。
 *
 * 界面里的服务代码一律经 getApi().call('领域.动作', …) 读写后端数据，不再自己发 SQL。
 *
 * 背后分两路，调用方看不出区别：
 * - 已经搬进知识库服务进程的领域（SERVICE_DOMAINS）：在 Electron 里经预加载脚本的端口直连服务
 *   （createBridgeApiClient(window.wenji.api)），变更批次由服务推来。
 * - 还没搬的领域：进程内适配器（createInProcessApi），各批任务把自己的进程内 handler 加进 inProcessHandlers；
 *   搬进服务后从这里删掉、把领域名加进 SERVICE_DOMAINS。
 * 不在 Electron 里（测试、浏览器预览）时一律进程内：跑 core 的同一份实现，连接是 inProcessDb（界面没有真连接，测试接桩）。
 */
import {
  ChangeBus,
  SERVICE_OPS as CONTRACT_OPS,
  createInProcessApi,
  type ApiClient,
  type ChangeMessage,
  type PartialHandlers,
} from '@reading/core/api';
import type { SqlExecutor } from '@reading/core/db';
import {
  createBridgeApiClient,
  createLegacyRowHandlers,
  createLibraryHandlers,
  createModelService,
  createPhotoHandlers,
  createSettingsHandlers,
  createTranslationHandlers,
} from '@reading/core/service';
import { inProcessDb } from './inProcessDb';
import i18n from '@/i18n';
import { getKeychainKey } from '../apiKeyStore';
import { appFetch } from '../httpClient';
import { UI_FEED_OPS, createUiFeedHandlers } from './feedHandlers';
import { followDigestWrites } from '@/services/digest/followDigestWrites';
import { applyChangeMessage } from '@/stores/entityCache';
import { adaptLibraryChanges } from './libraryChanges';

/** 由知识库服务进程实现的领域（与 packages/core/src/service/node/runtime.ts 的 handlers 对应） */
const SERVICE_DOMAINS = ['settings', 'system', 'models', 'books', 'progress', 'photos', 'translations', 'pages', 'topics', 'feeds', 'digests', 'checkpoints'] as const;

/**
 * 任务 15 搬进服务的导入侧领域：检索、段落块、转写（books 的原文 / 转写稿 / 章节 / 逐页 / 索引进度随 books 领域）。
 * 这三个领域没有进程内实现：没有服务进程（测试、浏览器预览）时回 unavailable。
 */
const SERVICE_IMPORT_DOMAINS = ['search', 'chunks', 'transcribe', 'jobs'] as const;

/**
 * 领域还没整个搬进服务、但已经由服务实现的单个操作（任务 9a 的 files.aliases、任务 14a 的 wiki 写入命令）。领域整个挪进 SERVICE_DOMAINS 后从这里删
 */
const SERVICE_OPS: ReadonlySet<string> = new Set([
  // pages.* / topics.* 已随任务 9b 整个挪进 SERVICE_DOMAINS
  'files.aliases',
  'files.mkdir',
  'files.move',
  'files.rename',
  'files.delete',
  'files.addAliases',
  'files.removeAliases',
  // 架构 v2 · W2：外部改动的对账在服务里做
  'files.reconcile',
  // 架构 v2 · B4：界面自己改了盘之后的库内记账（归属、审查快照、原文位置）
  'files.noteLocalChanges',
  // 任务 14b：订阅工具要的主题介绍、研究主题、主题总结取服务里的索引；tools.call 只是界面执行工具时的兜底（正常由调用方直连服务）
  'topics.list',
  'topics.intro',
  'topics.summaries',
  'tools.call',
]);

/** 进程内 handler 的连接（只在没有服务时用：测试接桩），懒取 */
const uiDb: SqlExecutor = {
  execute: async (sql, params) => (await inProcessDb()).execute(sql, params),
  select: async <T>(sql: string, params?: unknown[]) => (await inProcessDb()).select<T>(sql, params),
};

/** 进程内的一批写：逐条执行（只在测试里，没有并发写入方） */
async function inProcessBatch(statements: Array<{ sql: string; params: unknown[] }>): Promise<void> {
  for (const st of statements) await uiDb.execute(st.sql, st.params);
}

/** 还没搬进服务的领域的进程内 handler（任务 16 各批往这里加） */
function inProcessHandlers(bus: ChangeBus, withServiceDomains: boolean): PartialHandlers {
  return {
    // 没有服务进程时，搬进服务的领域也在进程内跑同一份实现
    ...(withServiceDomains ? createSettingsHandlers(uiDb, bus) : {}),
    ...(withServiceDomains ? createLegacyRowHandlers(uiDb) : {}),
    // 模型网关：Electron 里在服务进程（Key 不进界面）；没有服务时（测试、浏览器预览）同一份实现跑在这里
    ...(withServiceDomains
      ? createModelService({
          fetch: (url, init) => appFetch(url, init),
          readKey: provider => getKeychainKey(provider.keychainAccount ?? provider.id, provider.legacySettingsKey),
          lang: async () => (i18n.language?.startsWith('en') ? 'en' : 'zh'),
        }).handlers
      : {}),
    ...(withServiceDomains ? createLibraryHandlers(uiDb, bus) : {}),
    ...(withServiceDomains ? createPhotoHandlers(uiDb, bus) : {}),
    ...(withServiceDomains ? createTranslationHandlers(uiDb) : {}),
    // 订阅与速递（架构 v2 任务 B2 搬进服务）：没有服务时同一份实现按需加载进来
    ...(withServiceDomains ? lazyInProcessFeedHandlers(bus) : {}),
    // 订阅里留在界面的两个查询（内置目录、现抓全文），有没有服务都在这里
    ...createUiFeedHandlers(),
  };
}

/** feeds.* / digests.* 的进程内实现，第一次调用时才加载（抓取与解析不进首包） */
function lazyInProcessFeedHandlers(bus: ChangeBus): PartialHandlers {
  let loaded: Promise<PartialHandlers> | null = null;
  const load = () => (loaded ??= import('./inProcessFeeds').then(m => m.createInProcessFeedHandlers(uiDb, inProcessBatch, bus)));
  const handlers: Record<string, (args: never, ctx: never) => Promise<unknown>> = {};
  for (const op of Object.keys(CONTRACT_OPS)) {
    if (!/^(feeds|digests)\./.test(op) || UI_FEED_OPS.has(op)) continue;
    handlers[op] = async (args, ctx) => {
      const handler = (await load())[op as keyof PartialHandlers] as ((a: never, c: never) => Promise<unknown>) | undefined;
      if (!handler) throw new Error(`no in-process handler: ${op}`);
      return handler(args, ctx);
    };
  }
  return handlers as PartialHandlers;
}

let client: ApiClient | null = null;
/** 测试换上的桩（__setApiForTests）：当它就是服务 */
let stubbed = false;

/** 有没有知识库服务可连：Electron 里有预加载桥；测试换了桩也算。浏览器预览、普通测试没有 */
export function hasServiceApi(): boolean {
  return stubbed || (typeof window !== 'undefined' && !!window.wenji?.api);
}

function isServiceOpName(op: string): boolean {
  if (UI_FEED_OPS.has(op)) return false;
  if (SERVICE_OPS.has(op) || SERVICE_IMPORT_DOMAINS.some(d => op.startsWith(`${d}.`))) return true;
  return SERVICE_DOMAINS.some(d => op.startsWith(`${d}.`));
}

/** 这个操作现在由知识库服务进程接待（Electron 里有服务连接，且操作已搬进服务）；测试与浏览器预览里为 false */
export function servedByService(op: string): boolean {
  return typeof window !== 'undefined' && !!window.wenji?.api && isServiceOpName(op);
}

function build(): ApiClient {
  const bridge = typeof window !== 'undefined' ? window.wenji?.api : undefined;
  const bus = new ChangeBus(`ui-inprocess-${Date.now().toString(36)}`);
  const local = createInProcessApi(inProcessHandlers(bus, !bridge), bus, 'ui');
  if (!bridge) return local;
  // 服务反向问界面的事（看图、画 PDF 页、导入；任务 14b）
  void import('./uiHandlers').then(m => m.serveUiHandlers(bridge)).catch(e => console.warn('[api] ui handlers failed to register', e));
  const remote = createBridgeApiClient(bridge);
  // 助手经服务写的 wiki：界面跟上（文件树、索引、界面自己记的 rel、开着的编辑器）
  void import('../wiki/toolWriteFollower').then(m => m.followToolWrites(remote)).catch(e => console.warn('[api] tool write follower failed', e));
  return {
    call: (op, args, opts) => (isServiceOpName(op) ? remote.call(op, args, opts) : local.call(op, args, opts)),
    onChange(handler: (msg: ChangeMessage) => void) {
      const offs = [remote.onChange(handler), local.onChange(handler)];
      return () => offs.forEach(off => off());
    },
  };
}

export function getApi(): ApiClient {
  if (!client) {
    client = build();
    // 服务写了速递文件：正开着它的 wiki 编辑器重读（速递不进索引，没有 page 变更）
    followDigestWrites(client);
    // 变更推送进界面的实体缓存（窄订阅 hook 的数据源，见 src/stores/entityCache）
    // 服务推来的资料是契约 BookMeta，先合进缓存里那本的界面形状（封面、目录沿用），见 libraryChanges
    client.onChange(msg => applyChangeMessage(adaptLibraryChanges(msg)));
  }
  return client;
}

/** 仅测试用：换成桩（null = 下次 getApi 重新建真的） */
export function __setApiForTests(next: ApiClient | null): void {
  client = next;
  stubbed = next !== null;
  // 桩推的变更同样进实体缓存（同 getApi 里真客户端的接法）
  next?.onChange(msg => applyChangeMessage(adaptLibraryChanges(msg)));
}
