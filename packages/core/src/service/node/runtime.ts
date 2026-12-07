/**
 * 知识库服务的组装：仓储（SQLite）+ 意图日志 + 变更总线 + 各领域处理函数 + 协议服务端。
 * 与传输无关：Electron 的 utilityProcess 入口（packages/desktop/src/service/entry.ts）只负责把端口接进来；
 * 测试里直接起一个、用内存端点连。
 *
 * 任务 6 的范围：system / settings 两个领域走契约（任务 9a 起加上 wiki 索引的查询：pages.* / topics.* 的读、files.aliases、system.setWikiRoot；任务 11b 加 models：模型网关在这里跑）；其余领域还在界面的进程内适配器里，
 * 界面的裸 SQL 与少数纯数据命令经过渡期扩展操作（legacy.ts）由这里接待——主进程不再碰数据库。
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { ChangeBus, type PartialHandlers } from '../../api/client.js';
import { ApiError } from '../../api/protocol.js';
import { API_VERSION } from '../../api/version.js';
import { deleteBookWithDegrade, deleteTopicWithDegrade, moveBookToTopic } from '../../commands/index.js';
import { acquireDataDirLock } from '../../db/lock.js';
import { migrate } from '../../db/migrate.js';
import { dbPath as defaultDbPath } from '../../paths.js';
import { latestSchemaVersion } from '../../db/node.js';
import type { SqlExecutor } from '../../db/types.js';
import type { GatewayDeps } from '../../gateway/gateway.js';
import { readProviderKey } from '../../gateway/node.js';
import type { ProviderInfo } from '../../gateway/providers/index.js';
import type { UsageMeter } from '../../gateway/usage.js';
import { dailyBackupsDir, getAppDataDir, preMigrationBackupsDir } from '../../paths.js';
import { gitCommitsIdle } from '../../wiki/index.js';
import { APP_DB_URL, isServiceCommand, type ServiceCommand } from '../legacy.js';
import { ServiceServer, type ExtensionOps } from '../server.js';
import { createModelService } from '../models.js';
import { createUsageStore } from '../modelUsage.js';
import { createSettingsHandlers, settingsRepo } from '../settings.js';
import { createLegacyRowHandlers } from '../legacyRows.js';
import { createLibraryHandlers } from '../library.js';
import { createPhotoHandlers } from '../photos.js';
import { createTranslationHandlers } from '../translations.js';
import { createSystemHandlers } from '../system.js';
import { ContentMigrator, registerRewritePage } from '../migrations/index.js';
import { DailyBackup, prunePreMigrationBackups, vacuumBackup } from './backups.js';
import { sqlShape, type DiagLog, type DiagRecord } from './diagLog.js';
import { DataDoctor } from './doctor/index.js';
import { IntentLog } from './intentLog.js';
import { openRepository, type BatchStatement, type Repository } from './repository.js';
import { applyPendingRestore, lastRestore, listAllBackups, prepareRestore, RestoreError } from './restore.js';
import { WriteLog } from './writeLog.js';
import { createWikiHandlers } from './wikiHandlers.js';
import { startServiceFeeds } from './feedService.js';
import { createSourceHandlers } from './sourceHandlers.js';
import { TranscribeService, createTranscribeHandlers, type TranscribeServiceDeps } from './transcribe/service.js';
import { JobRegistry, createJobHandlers } from './jobs.js';
import { WikiIndexService } from './wikiIndex.js';
import { interactiveCall, runBackground, runInCall } from './callContext.js';
import { ServiceProbe, type ServiceProbeOptions } from './probe.js';
import { registerWikiTxn } from './wikiTxn.js';
import { createToolHandlers } from './toolHandlers.js';
import { createWikiWriteHandlers } from './wikiWriteHandlers.js';
import { createCheckpointHandlers, TurnTracker } from './checkpoints.js';

export { DataDirLockedError, describeHolder, type LockHolder } from '../../db/lock.js';

/** 数据库请求（裸 SQL）慢于这个记一笔：单队列，慢一条卡全部，阈值低 */
export const SLOW_DB_MS = 200;
/** 其余调用慢于这个记一笔 */
export const SLOW_CALL_MS = 1000;
/** x.diag.write 一次最多收多少条（防止异常情况下刷爆） */
const MAX_DIAG_BATCH = 200;

export interface KnowledgeServiceOptions {
  appVersion: string;
  /** 数据目录（库文件、备份、意图日志都在这下面）；默认 core/paths 的 app 数据目录 */
  dataDir?: string;
  /** 直接给库文件（测试用 ':memory:'） */
  dbFile?: string;
  /**
   * 统一诊断日志（服务是唯一写入方）。只记操作名、耗时、错误码这类元信息，不记正文、Key、网址查询串、SQL 参数。
   * 不给就不记（测试）。
   */
  diag?: DiagLog;
  /** 启动时把库的 schema 迁到最新（默认 true）。迁完才接待客户端，界面的 getDb() 再迁就是空跑 */
  migrate?: boolean;
  /** wiki 页面索引（任务 9a）：watch 关掉文件监听（测试自己喂变化），watchDebounceMs 改防抖 */
  wikiIndex?: { watch?: boolean; watchDebounceMs?: number };
  /** 订阅（任务 B2）：schedule = false 不起定时拉取（测试）；tickMs 调定时器间隔 */
  feeds?: { schedule?: boolean; tickMs?: number };
  /**
   * 模型网关（models.*）的接线。缺省：全局 fetch；Key 经 readProviderKey（环境变量 → 主进程交来的那份），
   * 都没有再看 settings 里早年的明文行（只读；迁进钥匙串仍由界面的设置页做）。测试里换成假的。
   */
  models?: Partial<Pick<GatewayDeps, 'fetch' | 'readKey'>>;
  /**
   * wiki 内容迁移（默认 true）：ready 之后在后台按内容版本号跑一轮，换 wiki 根时再跑。
   * 不挡启动：没有界面（无头）也照样跑。见 ../migrations/runner.ts
   */
  contentMigrations?: boolean;
  /** 转写（任务 15）：测试替换 Key、模型调用、fetch、抽音频 */
  transcribe?: Partial<Omit<TranscribeServiceDeps, 'db' | 'bus' | 'writeBatch'>>;
  /**
   * 自动备份（任务 A2）。daily：每天第一次启动、空闲后备份一次（默认：给了 dbFile 的测试库关、真库开）；
   * 其余是计时（测试缩短）。schema 迁移前的备份不受这里开关：库是文件就一定先备份。
   */
  backups?: { daily?: boolean; firstDelayMs?: number; idleMs?: number; intervalMs?: number };
  /**
   * 数据目录实例锁（默认拿）：一份数据同一时刻只许一个服务写。被活着的进程拿着时最多等 waitMs（默认不等），
   * 还拿不到就抛 DataDirLockedError（带持有者），不开库、不迁移。appPid 记进锁里，给后来者「切到那个窗口」用。
   * false 只给不碰真实目录的一次性场景（性能脚本里同一目录先后起两个服务那种），测试也默认拿。
   */
  lock?: false | { waitMs?: number; appPid?: number };
  /**
   * 数据体检（任务 A3，默认开）：意图日志恢复了东西、schema 迁移、内容迁移改了页面之后在后台跑一次，每周空闲时一次。
   * false = 不自动跑（测试自己调 service.doctor.run）
   */
  doctor?: boolean;
  /**
   * 服务探针（任务 B1，默认开）：事件循环延迟、请求排队等待、占着队列的大活，写诊断日志。
   * false 关掉（测试）；给对象改窗口 / 门槛，timers: false 不起定时器（手动 probe.flush）
   */
  probe?: false | Omit<ServiceProbeOptions, 'note'>;
  /**
   * 从备份恢复（任务 B6）：x.backup.restore 备好之后调它让宿主重启服务（换库文件在下次启动、开库之前做）。
   * 不给（测试、无头）就只落待办，下次启动时生效。
   */
  requestRestart?: () => void;
}

/** 界面发起、但一次要跑一串仓储任务的大请求：仓储里按后台排（任务 B1） */
export const BULK_OPS: ReadonlySet<string> = new Set(['search.library', 'system.backup']);

/** 请求在仓储里排队超过这个，单独记一笔（带排队与执行的拆分） */
export const QUEUED_CALL_MS = 100;

async function schemaVersion(ex: SqlExecutor): Promise<number> {
  const rows = await ex
    .select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1')
    .catch(() => [] as Array<{ version: number }>);
  return Number(rows[0]?.version ?? 0);
}

/** schema 迁移前备份失败：不迁移，服务不就绪，界面的请求一律回这句（见 startKnowledgeService） */
export class MigrationBackupError extends Error {
  constructor(readonly from: number, readonly to: number, cause: unknown) {
    const why = cause instanceof Error ? cause.message : String(cause);
    super(`升级数据库（v${from} → v${to}）前备份失败，为保护数据没有升级：${why}。请检查磁盘空间与数据目录权限后重启 app。`); // i18n-exception: 给界面与诊断日志的错误
    this.name = 'MigrationBackupError';
  }
}

/**
 * schema 迁移搬进服务：以前由界面在 getDb() 里推进，服务先起来接待了界面的设置读取，库还没建表就会读失败
 * （新装第一次启动）。库比本份 core 认识的新（跑着更新的 app 又退回旧版）时只记一笔、不动，和 openAppDb 同口径。
 *
 * 任务 A2：要迁移的老库（版本 > 0）先备份到 backups/pre-migration/（文件名带迁移前版本），备份失败抛
 * MigrationBackupError、一条迁移都不跑。新装的空库（版本 0）、内存库没什么可备份，直接迁。
 */
async function migrateSchema(
  repo: Repository,
  note: (r: DiagRecord) => void,
  backupDir: string | null,
): Promise<boolean> {
  return repo.exclusive(async (ex) => {
    const from = await schemaVersion(ex);
    const latest = latestSchemaVersion();
    if (from > latest) {
      note({ kind: 'schema-newer', from, latest });
      return false;
    }
    if (from === latest) return false;
    if (from > 0 && backupDir) {
      const tb = performance.now();
      let file: string;
      try {
        file = await vacuumBackup(ex, backupDir, `reading-sby-v${from}-`);
      } catch (e) {
        const err = new MigrationBackupError(from, latest, e);
        note({ kind: 'backup-failed', reason: 'pre-migration', from, to: latest, error: err.message });
        throw err;
      }
      const pruned = await prunePreMigrationBackups(backupDir).catch(() => [] as string[]);
      note({ kind: 'backup', reason: 'pre-migration', from, to: latest, file: path.basename(file), ms: Math.round(performance.now() - tb), pruned: pruned.length });
    }
    const t0 = performance.now();
    await migrate(ex);
    note({ kind: 'schema-migrated', from, to: await schemaVersion(ex), ms: Math.round(performance.now() - t0) });
    // 新装（从 0 建表）不算迁移：没有旧数据可对账
    return from > 0;
  });
}

export interface KnowledgeService {
  server: ServiceServer;
  bus: ChangeBus;
  repo: Repository;
  intents: IntentLog;
  /** 模型用量（经服务的模型调用与助手报来的） */
  modelUsage: UsageMeter;
  /** wiki 页面索引：启动时在后台建（不挡 ready），查询先等它 */
  wiki: WikiIndexService;
  /** wiki 内容迁移器（测试里 await migrator.idle() 等后台那轮跑完） */
  migrator: ContentMigrator;
  /** 转写任务（测试里 await transcribe.idle() 等后台转写跑完） */
  transcribe: TranscribeService;
  /** 每日备份（测试里 runOnce / idle） */
  dailyBackup: DailyBackup;
  /** 后台任务登记（任务 B3）：jobs.list / jobs.cancel */
  jobs: JobRegistry;
  /** 数据体检（任务 A3） */
  doctor: DataDoctor;
  /** 服务探针（任务 B1）；probe: false 时为 null */
  probe: ServiceProbe | null;
  isReady(): boolean;
  /**
   * 等后台活都停下：内容迁移（含重跑）、体检、欠着的停笔提交（现在就提交）、所有在途的 git 提交。
   * 关服务前调（close 是同步的，不等这些）；测试删临时目录前必须先等它，否则会撞上还在写 .git 的提交
   */
  settle(): Promise<void>;
  close(): void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Args = Record<string, any>;

/** 原 Tauri 命令在服务里的实现：名字与参数沿用 electron 主进程时的写法 */
/** 过渡期界面经裸 SQL / 老命令写了库：告诉依赖这些表的内存状态（wiki 索引）对一下 */
type DbWriteHook = (sql: string, params?: readonly unknown[]) => void;

/** 这些老命令动了 books / topics（原文位置、主题归属） */
const BOOK_TOPIC_COMMANDS = new Set<ServiceCommand>(['delete_book_with_degrade', 'delete_topic_with_degrade', 'move_book_to_topic']);

function legacyCommands(repo: Repository, onWrite: DbWriteHook): Record<ServiceCommand, (a: Args) => Promise<unknown>> {
  const x = repo.exclusive;
  return {
    db_execute_batch: async (a) => {
      const statements = (a.statements ?? []) as BatchStatement[];
      const out = await repo.executeBatch(statements);
      for (const st of statements) onWrite(st.sql, st.params);
      return out;
    },
    db_backup: () => repo.backup(),
    delete_book_with_degrade: (a) => x((ex) => deleteBookWithDegrade(ex, a.input.bookId)),
    delete_topic_with_degrade: (a) => x((ex) => deleteTopicWithDegrade(ex, a.topicId)),
    move_book_to_topic: (a) => x((ex) => moveBookToTopic(ex, a.input.bookId, a.input.topicId ?? null, a.input.source)),
  };
}

function legacyExtensions(
  repo: Repository,
  note: (r: DiagRecord) => void,
  diag: DiagLog | undefined,
  onWrite: DbWriteHook,
  writes: WriteLog,
): ExtensionOps {
  const commands = legacyCommands(repo, onWrite);
  const sqlArgs = (a: unknown) => {
    const { sql, params } = (a ?? {}) as { sql?: unknown; params?: unknown };
    if (typeof sql !== 'string') throw new ApiError('invalid_args', 'sql 必须是字符串');
    if (params != null && !Array.isArray(params)) throw new ApiError('invalid_args', 'params 必须是数组');
    return { sql, params: (params ?? undefined) as unknown[] | undefined };
  };
  // 主进程外壳（转写、照片导入等还没搬进服务的后台活）；界面那头的通道已删（预加载不再暴露，架构 v2 任务 B5），
  // 服务这边随主进程的裸 SQL 一起删（B5 第 3 步）
  const callers = ['ui', 'service'] as const;
  /** 裸 SQL 计时：慢于阈值记「动词 + 表名」与耗时（含排队，正是调用方等的时间） */
  const timedSql = async <T>(sql: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = performance.now();
    let ok = true;
    try {
      return await fn();
    } catch (e) {
      ok = false;
      throw e;
    } finally {
      const ms = performance.now() - t0;
      if (ms >= SLOW_DB_MS) note({ kind: 'slow-command', via: 'db', name: sqlShape(sql), ms: Math.round(ms), ok });
    }
  };
  return {
    'x.sql.load': {
      callers,
      handler: async (a) => {
        const url = (a as { url?: unknown } | null)?.url;
        if (url !== APP_DB_URL) throw new ApiError('invalid_args', `未知数据库：${String(url)}`);
        return true;
      },
    },
    'x.sql.select': {
      callers,
      handler: async (a) => {
        const { sql, params } = sqlArgs(a);
        return timedSql(sql, () => repo.db.select(sql, params));
      },
    },
    'x.sql.execute': {
      callers,
      handler: async (a, ctx) => {
        const { sql, params } = sqlArgs(a);
        let out: unknown;
        try {
          out = await timedSql(sql, () => repo.db.execute(sql, params));
        } catch (e) {
          writes.noteSql(sql, ctx.origin, false);
          throw e;
        }
        writes.noteSql(sql, ctx.origin, true);
        onWrite(sql, params);
        return out;
      },
    },
    'x.cmd': {
      callers,
      handler: async (a) => {
        const { cmd, args } = (a ?? {}) as { cmd?: unknown; args?: unknown };
        if (typeof cmd !== 'string' || !isServiceCommand(cmd)) throw new ApiError('unknown_op', `服务不接待这个命令：${String(cmd)}`);
        const out = await commands[cmd]((args ?? {}) as Args);
        if (BOOK_TOPIC_COMMANDS.has(cmd)) onWrite('UPDATE books, topics', []);
        return out;
      },
    },
    /** 统一诊断日志的写入口：主进程与界面送来的记录。界面连接送来的 src 一律记 renderer，不信自报 */
    'x.diag.write': {
      callers,
      handler: async (a, ctx) => {
        const records = (a as { records?: unknown } | null)?.records;
        if (!Array.isArray(records)) throw new ApiError('invalid_args', 'records 必须是数组');
        let n = 0;
        for (const r of records.slice(0, MAX_DIAG_BATCH)) {
          if (r && typeof r === 'object' && typeof (r as DiagRecord).kind === 'string') {
            const rec = r as DiagRecord;
            // 界面送来的一律记 renderer；主进程可以替界面转（兜底路径），带着 src 就照它
            const src = ctx.origin === 'ui' ? 'renderer' : typeof rec.src === 'string' ? rec.src : 'main';
            void diag?.write({ ...rec, src });
            n++;
          }
        }
        return n;
      },
    },
    /** 等排队的写完（导出前调） */
    'x.diag.flush': { callers: ['service'], handler: async () => (await diag?.flush(), null) },
  };
}

/**
 * 起知识库服务：先拿数据目录的实例锁，拿到了才开库、迁移、恢复意图日志。schema 迁移只在这里跑
 * （无头 MCP、内置助手、评测脚本都不迁移，见 db/node.ts 的 openAppDb）。
 */
export async function startKnowledgeService(opts: KnowledgeServiceOptions): Promise<KnowledgeService> {
  const dataDir = opts.dataDir ?? getAppDataDir();
  const lock =
    opts.lock === false
      ? null
      : await acquireDataDirLock(
          dataDir,
          { kind: 'app', version: opts.appVersion, ...(opts.lock?.appPid ? { appPid: opts.lock.appPid } : {}) },
          { waitMs: opts.lock?.waitMs ?? 0 },
        );
  try {
    const svc = await assemble(opts, dataDir);
    return {
      ...svc,
      close() {
        svc.close();
        lock?.release();
      },
    };
  } catch (e) {
    lock?.release();
    throw e;
  }
}

async function assemble(opts: KnowledgeServiceOptions, dataDir: string): Promise<KnowledgeService> {
  const note = (r: DiagRecord) => void opts.diag?.write({ src: 'service', ...r });
  const probe = opts.probe === false ? null : new ServiceProbe({ note, ...opts.probe });
  // 上次在设置页选了「从备份恢复」：开库之前换库文件（任务 B6，见 restore.ts）
  const restored = opts.dbFile === ':memory:' ? null : await applyPendingRestore(dataDir, opts.dbFile ?? defaultDbPath(dataDir));
  if (restored) note({ kind: restored.ok ? 'restore' : 'restore-failed', backupKind: restored.kind, backup: restored.name, preRestore: restored.preRestore, ...(restored.error ? { error: restored.error } : {}) });
  const repo = openRepository({
    dataDir,
    ...(opts.dbFile ? { file: opts.dbFile } : {}),
    ...(probe ? { onTask: (r: Parameters<ServiceProbe['task']>[0]) => probe.task(r) } : {}),
  });
  const bus = new ChangeBus(randomUUID());
  const intents = new IntentLog({
    dir: path.join(dataDir, 'service', 'intents'),
    log: (level, message, data) => {
      if (level !== 'info') note({ kind: 'intent', level, message, ...data });
      (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(`[service] ${message}`);
    },
  });
  let ready = false;
  let wiki: WikiIndexService | null = null;
  /** 最近一次有请求的时间（每日备份挑空闲时跑） */
  let lastActivity = Date.now();
  let doctor: DataDoctor | null = null;
  // 后台任务登记（任务 B3）：jobs.list / jobs.cancel；清单落在 service/jobs.json，上次没跑完的读回来记成失败
  const jobs = new JobRegistry({ bus, file: opts.dbFile === ':memory:' ? null : path.join(dataDir, 'service', 'jobs.json'), note });
  await jobs.load();
  /** 整库备份（VACUUM INTO 一条语句，停不下）登记成不可取消的 backup 任务 */
  const backupJob = <T>(fn: () => Promise<T>) => jobs.run('backup', null, () => fn(), { cancellable: false });

  const settings = settingsRepo(repo.db);
  const readKey = opts.models?.readKey ?? (async (provider: ProviderInfo) => {
    const key = await readProviderKey(provider);
    if (key || !provider.legacySettingsKey) return key;
    // 这个键不在设置登记表里（Key 不该进库），按原文读
    const raw = await settings.getRaw([provider.legacySettingsKey]).catch(() => new Map<string, string>());
    return raw.get(provider.legacySettingsKey)?.trim() || undefined;
  });
  const usageStore = createUsageStore(repo.db);
  const models = createModelService({
    store: usageStore,
    fetch: opts.models?.fetch ?? ((url, init) => fetch(url, init)),
    readKey,
    lang: async () => ((await settings.get('ui_language')) === 'en' ? 'en' : 'zh'),
    warn: (message) => note({ kind: 'model-warn', message }),
  });
  // 每次模型调用记一笔元信息（任务、模型、token、耗时、成败），不记正文；并按天累加进 model_usage_daily（任务 B6）
  models.usage.subscribe((r) => {
    void usageStore.add(r).catch((e: unknown) => note({ kind: 'model-usage-save-failed', error: e instanceof Error ? e.message : String(e) }));
    note({
      kind: 'model-call',
      source: r.source,
      task: r.task,
      model: `${r.provider}/${r.model}`,
      tokens: r.totalTokens,
      ms: Math.round(r.ms),
      ok: r.ok,
      ...(r.error ? { error: r.error.slice(0, 120) } : {}),
    });
  });

  /**
   * 书库的写（books.patch / create 改原文位置、旧分组表……）要让 wiki 索引知道：原文位置、主题 id 是索引里资料那一侧的数据。
   * 过渡期界面的裸 SQL 经 x.sql 时也是这样通知的（见下面 legacyExtensions），搬成契约操作后照旧
   */
  const libraryDb: SqlExecutor = {
    select: (sql, params) => repo.db.select(sql, params),
    execute: async (sql, params) => {
      const result = await repo.db.execute(sql, params);
      wiki?.noteDbWrite(sql, params);
      return result;
    },
  };

  const handlers: PartialHandlers = {
    ...createSettingsHandlers(repo.db, bus),
    // 不进登记表的老行（一次性修复标记、API Key 历史明文行、知识地图 v4；架构 v2 任务 B5）
    ...createLegacyRowHandlers(repo.db),
    ...models.handlers,
    ...createSystemHandlers({ db: repo.db, appVersion: opts.appVersion, isReady: () => ready, backup: () => backupJob(() => repo.backup()) }),
    ...createJobHandlers(jobs),
    // 书库元数据与阅读进度（任务 16b）
    ...createLibraryHandlers(libraryDb, bus),
    // 照片集的库读写（架构 v2 任务 B3）；清点、导入、删文件仍在主进程
    ...createPhotoHandlers(libraryDb, bus),
    // 划词翻译的存档（架构 v2 任务 B4）
    ...createTranslationHandlers(repo.db),
    // 删一份资料在库里的那部分（架构 v2 任务 B5，原界面经 x.cmd 调 delete_book_with_degrade）：一条独占事务，
    // 之后告诉索引资料少了一份（原文位置在索引里）；原文文件、图片等库外的东西界面自己清
    'books.delete': async ({ id }, ctx) => {
      await repo.exclusive((ex) => deleteBookWithDegrade(ex, id));
      wiki?.noteDbWrite('DELETE FROM books', [id]);
      bus.publish(ctx.origin, ctx.requestId, [{ entity: 'book', op: 'remove', key: id }]);
      return { degradedPages: 0 };
    },
  };

  // 写入流水（任务 B6）：每个写操作记操作名、发起方、路径、结局，不记正文
  const writes = new WriteLog(note);
  const extensions = legacyExtensions(repo, note, opts.diag, (sql, params) => wiki?.noteDbWrite(sql, params), writes);
  const server = new ServiceServer({
    handlers,
    bus,
    extensions,
    isReady: () => ready,
    // 每个请求一个交互上下文：仓储里排在后台活前面，排队等待与执行时间记到它名下（任务 B1）
    callScope: (op) => {
      // 大批量的请求（全库检索、整库备份）虽是界面发起，按后台排：别让开页、存进度这类小请求排在它们一串任务后面
      const stats = BULK_OPS.has(op) ? { ...interactiveCall(op), lane: 'background' as const } : interactiveCall(op);
      return {
        run: async (fn) => {
          // 诊断日志自己的写入不进统计（量的是用户在等的请求）
          const token = probe && !op.startsWith('x.diag.') ? probe.begin(op) : 0;
          const t0 = performance.now();
          try {
            return await runInCall(stats, fn);
          } finally {
            if (token) probe!.end(token, stats.queueMs, performance.now() - t0, stats.lane);
          }
        },
        measures: () => ({ queueMs: Math.round(stats.queueMs), dbMs: Math.round(stats.dbMs) }),
      };
    },
    onCall: (r) => {
      lastActivity = Date.now();
      doctor?.noteActivity();
      writes.noteCall(r);
      if (r.op.startsWith('x.diag.')) return;
      // 在仓储里排了很久的（被备份、检索这类大活堵住）：单独记，带排队与执行的拆分
      if ((r.queueMs ?? 0) >= QUEUED_CALL_MS) {
        note({ kind: 'call-queued', name: r.op, origin: r.origin, ms: r.ms, queueMs: r.queueMs, dbMs: r.dbMs });
      }
      // 裸 SQL 由 timedSql 记（带表名）；老通道的失败多是界面探测性的 SQL，不记
      if (r.op.startsWith('x.sql.')) return;
      if (r.error && r.error !== 'cancelled' && r.error !== 'not_found' && r.error !== 'conflict' && !r.op.startsWith('x.')) {
        note({ kind: 'call-failed', name: r.op, origin: r.origin, ms: r.ms, code: r.error });
      } else if (r.ms >= SLOW_CALL_MS || (!r.op.startsWith('x.') && r.ms >= SLOW_DB_MS)) {
        note({ kind: 'slow-command', via: 'service', name: r.op, origin: r.origin, ms: r.ms, ok: !r.error, queueMs: r.queueMs, dbMs: r.dbMs });
      }
    },
  });

  let schemaMigrated = false;
  if (opts.migrate !== false) {
    try {
      schemaMigrated = await migrateSchema(repo, note, opts.dbFile === ':memory:' ? null : preMigrationBackupsDir(dataDir));
    } catch (e) {
      // 迁移前备份失败（MigrationBackupError）或迁移本身失败：关库抛出，一条后续都不做。
      // 进程入口见到 MigrationBackupError 就起 startBlockedService，不退出重启
      repo.close();
      throw e;
    }
  }
  // 原子命令的计划在各领域搬进服务时登记（任务 9 / 14 起）；登记完再恢复上次没收尾的
  registerRewritePage(intents, repo.db);
  // wiki 写入命令的事务（任务 14）：收尾改了地图坐标的设置行就发 setting 变更
  registerWikiTxn(intents, {
    repo,
    onSettings: (keys) => {
      void Promise.all(keys.filter((key) => key !== 'wiki_graph_layout_v4').map(async (key) => {
        const rows = await repo.db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [key]);
        let value: unknown = null;
        try { value = rows[0] ? JSON.parse(rows[0].value) : null; } catch { /* 坏值当没设 */ }
        bus.publish('service', null, [{ entity: 'setting', op: 'upsert', key, value }]);
      }));
    },
  });
  const outcomes = await intents.recover();
  for (const o of outcomes) note({ kind: 'intent-recovered', ...o });
  // wiki 索引：库迁完再起（要读 settings / books / wiki_page_state）。不等它建完就接待客户端：
  // 设置、裸 SQL 照常；索引类查询自己等 wiki.ready。界面没开（无头启动）也照样建好、照样监听
  // 助手每轮检查点（W3）：进行中的一轮记助手动到的路径；监听认出的没人认领的改动，有一轮在跑算 AI、否则算用户
  const turns = new TurnTracker();
  const wikiIndex = new WikiIndexService({
    db: repo.db,
    bus,
    note,
    externalAuthor: () => (turns.active() ? 'ai' : 'user'),
    ...(opts.wikiIndex?.watch === false ? { watch: false } : {}),
    ...(opts.wikiIndex?.watchDebounceMs !== undefined ? { watchDebounceMs: opts.wikiIndex.watchDebounceMs } : {}),
  });
  wiki = wikiIndex;
  Object.assign(handlers, createWikiHandlers({ wiki: wikiIndex, db: repo.db, bus }));
  // 写入命令（任务 14a）：pages.write 撞写防护、建 / 挪 / 改名 / 删、关系地图
  const wikiWrites = createWikiWriteHandlers({ wiki: wikiIndex, repo, bus, intents, note, turns });
  Object.assign(handlers, wikiWrites.handlers);
  Object.assign(handlers, createCheckpointHandlers({ wiki: wikiIndex, repo, tracker: turns, runAs: (ctx, msg, plan) => wikiWrites.runAs(ctx, msg, plan) }));
  // 任务 15：资料原文、检索、段落块；转写在服务里跑
  Object.assign(handlers, createSourceHandlers({ db: repo.db }));
  const transcribe = new TranscribeService({
    db: repo.db,
    bus,
    // 转写由请求发起、在后台跑完：写库按后台排队
    writeBatch: statements => runBackground('transcribe.write', () => repo.executeBatch(statements)),
    note,
    jobs,
    ...opts.transcribe,
  });
  Object.assign(handlers, createTranscribeHandlers(transcribe));
  // 任务 14b：主题与页面那四件工具在服务里执行（写入带着发起方走上面的写入命令）
  Object.assign(handlers, createToolHandlers({ db: repo.db, wiki: wikiIndex, handlers, callUi: (op, args, timeoutMs) => server.callUi(op, args, timeoutMs) }));
  // 订阅与速递（架构 v2 任务 B2）：数据、定时拉取、关注、速递文件都在服务里，界面关着到期的源也照样拉
  const feeds = startServiceFeeds({
    repo,
    bus,
    currentRoot: () => wikiIndex.currentRoot,
    note,
    ...(opts.feeds?.schedule === false ? { schedule: false } : {}),
    ...(opts.feeds?.tickMs !== undefined ? { tickMs: opts.feeds.tickMs } : {}),
  });
  Object.assign(handlers, feeds.handlers);
  // 数据体检（任务 A3）：只读为主，自动修复限派生物与垃圾；结果写诊断日志，不打扰用户
  const dataDoctor = new DataDoctor({ db: repo.db, exclusive: repo.exclusive, dataDir, wiki: wikiIndex, note });
  doctor = dataDoctor;
  const autoDoctor = opts.doctor !== false;
  const runDoctor = (reason: 'recovery' | 'schema-migration' | 'content-migration' | 'restore') => {
    if (autoDoctor) void runBackground(`doctor.${reason}`, () => dataDoctor.run(reason)).catch((e: unknown) => note({ kind: 'doctor-failed', reason, error: String(e) }));
  };
  // 内部查询口（设置页那一行由任务 B6 接）：给上一份报告；run 为真时现跑一次
  extensions['x.doctor.report'] = {
    callers: ['ui', 'service'],
    handler: async (a) => ((a as { run?: unknown } | null)?.run === true ? dataDoctor.run('manual') : dataDoctor.lastReport()),
  };
  // 从备份恢复（任务 B6，设置页用；契约放宽后再进 system.*）
  extensions['x.backup.list'] = {
    callers: ['ui', 'service'],
    handler: async () => ({ backups: await listAllBackups(dataDir), lastRestore: await lastRestore(dataDir) }),
  };
  extensions['x.backup.restore'] = {
    callers: ['ui', 'service'],
    handler: async (a) => {
      if (opts.dbFile === ':memory:') throw new ApiError('unavailable', '内存库不能恢复');
      const { kind, name } = (a ?? {}) as { kind?: unknown; name?: unknown };
      let r: { preRestore: string; schemaVersion: number };
      try {
        r = await prepareRestore({ dataDir, exclusive: repo.exclusive, kind, name });
      } catch (e) {
        if (e instanceof RestoreError) throw new ApiError('invalid_args', e.message);
        throw e;
      }
      note({ kind: 'restore-requested', backupKind: String(kind), backup: String(name), preRestore: r.preRestore, schemaVersion: r.schemaVersion });
      // 回执先送出去，再让宿主重启服务（换库在下次启动、开库之前）
      const restarting = !!opts.requestRestart;
      if (opts.requestRestart) setTimeout(opts.requestRestart, 300);
      return { preRestore: r.preRestore, restarting };
    },
  };
  // 模型用量按天（设置页那一行）：契约的 models.usage 给总计
  extensions['x.models.usageByDay'] = {
    callers: ['ui', 'service'],
    handler: async (a) => {
      const days = Number((a as { days?: unknown } | null)?.days ?? 30);
      return usageStore.byDay(Number.isFinite(days) ? Math.min(366, Math.max(1, Math.floor(days))) : 30);
    },
  };
  ready = true;
  note({ kind: 'service-start', version: opts.appVersion, pendingIntents: await intents.pendingCount() });
  // 恢复过意图（补完或回滚了上次崩在半路的命令）、迁过 schema、刚从备份恢复：对一次账
  if (restored?.ok) runDoctor('restore');
  else if (outcomes.length > 0) runDoctor('recovery');
  else if (schemaMigrated) runDoctor('schema-migration');
  if (autoDoctor) dataDoctor.startWeekly();

  const dailyOn = opts.backups?.daily ?? !opts.dbFile;
  const daily = new DailyBackup({
    dir: dailyBackupsDir(dataDir),
    exclusive: (fn) => repo.exclusive(fn),
    lastActivity: () => lastActivity,
    note,
    asJob: backupJob,
    ...(opts.backups?.firstDelayMs !== undefined ? { firstDelayMs: opts.backups.firstDelayMs } : {}),
    ...(opts.backups?.idleMs !== undefined ? { idleMs: opts.backups.idleMs } : {}),
    ...(opts.backups?.intervalMs !== undefined ? { intervalMs: opts.backups.intervalMs } : {}),
  });
  if (dailyOn) daily.start();

  const migrator = new ContentMigrator({
    db: repo.db,
    intents,
    bus,
    note,
    plan: (root, message, fn) => wikiWrites.runPlan(root, message, fn),
    // 只改内容的迁移改过的页：进服务索引、发批次（服务自己写的盘监听不报）
    afterWrite: async (root, rels) => {
      if (wikiIndex.currentRoot === root) await wikiIndex.applyWrite(rels, { origin: 'service', requestId: null });
      else bus.resync('wiki', 'content-migration');
    },
  });
  let unsubscribeRoot = () => {};
  let unsubscribePaths = () => {};
  if (opts.contentMigrations !== false) {
    // 内容迁移改了页面（含挪文件的事务）：对一次账
    // 换根由 settings.set 请求触发，但迁移本身是后台活
    const migrate = () =>
      void runBackground('content-migration', () => migrator.schedule()).then(() => {
        const r = migrator.lastResult;
        if (r && (r.changed.length > 0 || r.planned > 0)) runDoctor('content-migration');
      });
    migrate();
    unsubscribeRoot = bus.subscribe((m) => {
      if (m.type !== 'changes') return;
      // 换 wiki 根（界面经 settings.set 写 wiki_root）：新根按它自己的版本号跑
      if (m.changes.some((c) => c.entity === 'setting' && c.key === 'wiki_root')) migrate();
      // 挪动 / 改名（写入命令或监听认出的）：计划文件夹对回登记表
      else if (m.changes.some((c) => c.op === 'move')) migrator.noteMoves();
    });
    // 外部又按老结构写了（sources/ 下的内容总结、.data/plan.json）：重跑对应的迁移
    unsubscribePaths = wikiIndex.onWatchedPaths((rels) => migrator.notePaths(rels));
  }

  return {
    server,
    bus,
    repo,
    intents,
    modelUsage: models.usage,
    wiki: wikiIndex,
    migrator,
    transcribe,
    dailyBackup: daily,
    jobs,
    doctor: dataDoctor,
    probe,
    isReady: () => ready,
    async settle() {
      // 迁移跑完可能触发体检、体检可能补提交：转两圈，直到都静下来
      for (let i = 0; i < 2; i++) {
        await migrator.idle();
        await dataDoctor.idle();
        await wikiWrites.flush();
        await gitCommitsIdle();
      }
    },
    close() {
      ready = false;
      probe?.close();
      writes.close();
      daily.close();
      dataDoctor.close();
      // 欠着的停笔提交不补：下一次提交（git add -A）会一并收进去
      wikiWrites.close();
      transcribe.close();
      void jobs.close();
      feeds.close();
      wikiIndex.close();
      unsubscribeRoot();
      unsubscribePaths();
      migrator.close();
      server.closeAll();
      repo.close();
    },
  };
}

/**
 * 迁移前备份失败后，进程入口起的「停住的服务」：不开库，契约操作回「服务还在启动」（system.info 回 ready: false），
 * 裸 SQL 与老命令回这句原因。不退出是因为退出会被主进程按退避反复拉起，界面只看到一直在启动、看不到原因；
 * 界面的 getDb() 也就迁不了这个库（它的迁移不备份）。用户腾出空间后重启 app 再来一次。
 */
export function startBlockedService(opts: { appVersion: string; reason: string }): Pick<KnowledgeService, 'server' | 'bus' | 'isReady' | 'close'> {
  const bus = new ChangeBus(randomUUID());
  const blocked = () => {
    throw new ApiError('unavailable', opts.reason);
  };
  const server = new ServiceServer({
    handlers: {
      'system.info': async () => ({
        apiVersion: API_VERSION,
        appVersion: opts.appVersion,
        dbVersion: 0,
        wikiRoot: null,
        uiLanguage: 'zh' as const,
        ready: false,
      }),
    },
    bus,
    extensions: Object.fromEntries(
      ['x.sql.load', 'x.sql.select', 'x.sql.execute', 'x.cmd'].map((op) => [op, { callers: ['ui', 'service'] as const, handler: async () => blocked() }]),
    ) as ExtensionOps,
    isReady: () => false,
  });
  return { server, bus, isReady: () => false, close: () => server.closeAll() };
}
