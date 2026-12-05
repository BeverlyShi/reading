/**
 * 知识库服务的组装：仓储（SQLite）+ 意图日志 + 变更总线 + 各领域处理函数 + 协议服务端。
 * 与传输无关：Electron 的 utilityProcess 入口（packages/desktop/src/service/entry.ts）只负责把端口接进来；
 * 测试里直接起一个、用内存端点连。
 *
 * 任务 6 的范围：system / settings 两个领域走契约；其余领域还在界面的进程内适配器里，
 * 界面的裸 SQL 与少数纯数据命令经过渡期扩展操作（legacy.ts）由这里接待——主进程不再碰数据库。
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { ChangeBus, type PartialHandlers } from '../../api/client.js';
import { ApiError } from '../../api/protocol.js';
import {
  deleteBookWithDegrade,
  deleteTopicWithDegrade,
  moveBookToTopic,
  updateChunkContextsBatch,
  writeChapterPhase1,
} from '../../commands/index.js';
import { backfillChunkFts, searchChunksFts } from '../../fts/index.js';
import { getAppDataDir } from '../../paths.js';
import { searchSimilarChunks, writeChunkEmbeddingsBatch } from '../../vector/index.js';
import { APP_DB_URL, isServiceCommand, type ServiceCommand } from '../legacy.js';
import { ServiceServer, type ExtensionOps } from '../server.js';
import { createSettingsHandlers } from '../settings.js';
import { createSystemHandlers } from '../system.js';
import { IntentLog } from './intentLog.js';
import { openRepository, type BatchStatement, type Repository } from './repository.js';

export type DiagLevel = 'info' | 'warn' | 'error';
/** 诊断日志的写入口：只记操作名、耗时、错误码这类元信息，不记正文、Key、网址查询串 */
export type DiagLogger = (level: DiagLevel, event: string, data?: Record<string, unknown>) => void;

export interface KnowledgeServiceOptions {
  appVersion: string;
  /** 数据目录（库文件、备份、意图日志都在这下面）；默认 core/paths 的 app 数据目录 */
  dataDir?: string;
  /** 直接给库文件（测试用 ':memory:'） */
  dbFile?: string;
  log?: DiagLogger;
  /** 调用超过这么久记一笔慢调用（毫秒） */
  slowCallMs?: number;
}

export interface KnowledgeService {
  server: ServiceServer;
  bus: ChangeBus;
  repo: Repository;
  intents: IntentLog;
  isReady(): boolean;
  close(): void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Args = Record<string, any>;

/** 原 Tauri 命令在服务里的实现：名字与参数沿用 electron 主进程时的写法 */
function legacyCommands(repo: Repository): Record<ServiceCommand, (a: Args) => Promise<unknown>> {
  const x = repo.exclusive;
  return {
    db_execute_batch: (a) => repo.executeBatch((a.statements ?? []) as BatchStatement[]),
    db_backup: () => repo.backup(),
    write_chapter_phase1: (a) => x((ex) => writeChapterPhase1(ex, a.chapterChunk, a.paragraphChunks ?? [], a.sentences ?? [])),
    write_chunk_embeddings_batch: (a) => x((ex) => writeChunkEmbeddingsBatch(ex, a.embeddings ?? [])),
    search_similar_chunks: (a) =>
      x((ex) =>
        searchSimilarChunks(ex, {
          bookId: a.bookId,
          queryEmbedding: a.queryEmbedding,
          topK: a.topK,
          chapterChunkIds: a.chapterChunkIds ?? null,
        }),
      ),
    search_chunks_fts: (a) =>
      x((ex) => searchChunksFts(ex, { bookId: a.bookId, query: a.query, topK: a.topK, chapterChunkIds: a.chapterChunkIds ?? null })),
    backfill_chunk_fts: (a) => x((ex) => backfillChunkFts(ex, a.bookId)),
    update_chunk_contexts_batch: (a) => x((ex) => updateChunkContextsBatch(ex, a.items ?? [])),
    delete_book_with_degrade: (a) => x((ex) => deleteBookWithDegrade(ex, a.input.bookId)),
    delete_topic_with_degrade: (a) => x((ex) => deleteTopicWithDegrade(ex, a.topicId)),
    move_book_to_topic: (a) => x((ex) => moveBookToTopic(ex, a.input.bookId, a.input.topicId ?? null, a.input.source)),
  };
}

function legacyExtensions(repo: Repository): ExtensionOps {
  const commands = legacyCommands(repo);
  const sqlArgs = (a: unknown) => {
    const { sql, params } = (a ?? {}) as { sql?: unknown; params?: unknown };
    if (typeof sql !== 'string') throw new ApiError('invalid_args', 'sql 必须是字符串');
    if (params != null && !Array.isArray(params)) throw new ApiError('invalid_args', 'params 必须是数组');
    return { sql, params: (params ?? undefined) as unknown[] | undefined };
  };
  // 界面（过渡期的裸 SQL）与主进程外壳（转写、照片导入等还没搬进服务的后台活）
  const callers = ['ui', 'service'] as const;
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
        return repo.db.select(sql, params);
      },
    },
    'x.sql.execute': {
      callers,
      handler: async (a) => {
        const { sql, params } = sqlArgs(a);
        return repo.db.execute(sql, params);
      },
    },
    'x.cmd': {
      callers,
      handler: async (a) => {
        const { cmd, args } = (a ?? {}) as { cmd?: unknown; args?: unknown };
        if (typeof cmd !== 'string' || !isServiceCommand(cmd)) throw new ApiError('unknown_op', `服务不接待这个命令：${String(cmd)}`);
        return commands[cmd]((args ?? {}) as Args);
      },
    },
  };
}

export async function startKnowledgeService(opts: KnowledgeServiceOptions): Promise<KnowledgeService> {
  const log: DiagLogger = opts.log ?? (() => {});
  const dataDir = opts.dataDir ?? getAppDataDir();
  const slowCallMs = opts.slowCallMs ?? 500;
  const repo = openRepository({ dataDir, ...(opts.dbFile ? { file: opts.dbFile } : {}) });
  const bus = new ChangeBus(randomUUID());
  const intents = new IntentLog({
    dir: path.join(dataDir, 'service', 'intents'),
    log: (level, message, data) => log(level, 'intent', { message, ...data }),
  });
  let ready = false;

  const handlers: PartialHandlers = {
    ...createSettingsHandlers(repo.db, bus),
    ...createSystemHandlers({ db: repo.db, appVersion: opts.appVersion, isReady: () => ready, backup: () => repo.backup() }),
  };

  const server = new ServiceServer({
    handlers,
    bus,
    extensions: legacyExtensions(repo),
    isReady: () => ready,
    onCall: (r) => {
      if (r.error && r.error !== 'cancelled' && r.error !== 'not_found' && r.error !== 'conflict') {
        // 老通道（x.*）的失败多是界面自己探测性的 SQL，记成 warn；契约操作的 internal 才是真错
        const level = r.error === 'internal' && !r.op.startsWith('x.') ? 'error' : 'warn';
        log(level, 'call-failed', { op: r.op, origin: r.origin, ms: r.ms, code: r.error });
      } else if (r.ms >= slowCallMs) {
        log('warn', 'slow-call', { op: r.op, origin: r.origin, ms: r.ms });
      }
    },
  });

  // 原子命令的计划在各领域搬进服务时登记（任务 9 / 14 起）；登记完再恢复上次没收尾的
  const outcomes = await intents.recover();
  for (const o of outcomes) log(o.result === 'failed' || o.result === 'unknown' ? 'error' : 'info', 'intent-recovered', { ...o });
  ready = true;
  log('info', 'service-ready', { instance: bus.instance });

  return {
    server,
    bus,
    repo,
    intents,
    isReady: () => ready,
    close() {
      ready = false;
      server.closeAll();
      repo.close();
    },
  };
}
