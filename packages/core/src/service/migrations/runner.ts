/**
 * 内容迁移器：wiki 文件内容的 schema 版本号 + 按版本跑一次的迁移（架构任务 10）。
 *
 * 以前四个内容迁移挂在界面 App 的 React hook 上，每次打开 app、每次文件树刷新都扫全库，且只在界面开着时跑——
 * 助手和无头 MCP 可能读到没迁的数据。现在：
 *   · 每个 wiki 根有一个内容版本号（settings 行 `wiki_content_version:<root>`，服务内部用，不进契约，客户端读写不到）；
 *   · 服务启动（ready 之后在后台）与换 wiki 根时，跑版本号之后的迁移；版本已是最新就只读一行设置，不扫盘；
 *   · 迁移按版本顺序跑，全部页面迁成功才把版本推到这一版；有页失败或前提不满足就停在它之前，后面的迁移照跑
 *     （都幂等），下次启动从停下的那一版接着；
 *   · 改页面走意图日志（pageRewrite.ts），每个迁移有改动时提交一次 git；有改动就推 resync(wiki)，界面整体重拉；
 *   · 结局写诊断日志（content-migrated / content-migration-failed）；
 *   · 回滚点（任务 A2）：每轮第一个真要跑的迁移之前，把 wiki 根现状提交一次 git 并打标签
 *     `pre-content-migration-v<版本>`（见 wikiSnapshotTag）；打不上就整轮不跑、版本不动，下次启动再试。
 *
 * 内容总结迁移（sources/）与学习计划迁移（.data/plan.json）要挪文件、改反链、状态改键，等任务 14 把挪文件
 * 做进服务后作为后续版本接上；在那之前仍由界面的 hook 负责。
 */
import fs from 'node:fs/promises';

import type { ChangeBus } from '../../api/client.js';
import type { SqlExecutor } from '../../db/types.js';
import { wikiCommit, wikiListTree, wikiReadFile, wikiSnapshotTag, wikiWriteFile } from '../../wiki/index.js';
import type { DiagRecord } from '../node/diagLog.js';
import type { IntentLog } from '../node/intentLog.js';
import { rewritePage } from './pageRewrite.js';
import { relationsMigration } from './relations.js';
import { retireKnowledgeMigration } from './retireKnowledge.js';
import { candidatePageRels, classifyPage, type ScannedPage, type WikiScan } from './scan.js';
import type { ContentMigration, MigrationContext, UiLanguage } from './types.js';

/** 按版本排好的全部内容迁移 */
export const CONTENT_MIGRATIONS: readonly ContentMigration[] = [relationsMigration, retireKnowledgeMigration];

export const CONTENT_VERSION_KEY_PREFIX = 'wiki_content_version:';
const LAYOUT_V2_KEY_PREFIX = 'wiki_layout_v2_done:';

export function latestContentVersion(migrations: readonly ContentMigration[] = CONTENT_MIGRATIONS): number {
  return migrations.reduce((max, m) => Math.max(max, m.version), 0);
}

async function readSetting(db: SqlExecutor, key: string): Promise<string | null> {
  const rows = await db.select<Array<{ value: string | null }>>('SELECT value FROM settings WHERE key = ?', [key]);
  return rows.length > 0 ? (rows[0].value ?? '') : null;
}

async function writeSetting(db: SqlExecutor, key: string, value: string): Promise<void> {
  await db.execute('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
}

export async function readContentVersion(db: SqlExecutor, root: string): Promise<number> {
  const raw = await readSetting(db, CONTENT_VERSION_KEY_PREFIX + root);
  const n = Number(raw);
  return raw !== null && Number.isInteger(n) && n > 0 ? n : 0;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface MigrationRunResult {
  root: string;
  /** 这一轮开始前打的 git 回滚点标签（没有迁移真跑就是 null） */
  snapshotTag: string | null;
  from: number;
  to: number;
  /** 改动过的文件 */
  changed: string[];
  failures: Array<{ migration: string; rel: string | null; error: string }>;
  /** 前提不满足、跳过的迁移 */
  deferred: string[];
}

export interface ContentMigratorOptions {
  db: SqlExecutor;
  intents: IntentLog;
  bus: ChangeBus;
  note?: (r: DiagRecord) => void;
  migrations?: readonly ContentMigration[];
}

export class ContentMigrator {
  private readonly migrations: readonly ContentMigration[];
  private running: Promise<void> | null = null;
  private again = false;
  /** 最近一次跑完的结局（测试与诊断用） */
  lastResult: MigrationRunResult | null = null;

  constructor(private readonly opts: ContentMigratorOptions) {
    this.migrations = [...(opts.migrations ?? CONTENT_MIGRATIONS)].sort((a, b) => a.version - b.version);
    const versions = this.migrations.map((m) => m.version);
    if (new Set(versions).size !== versions.length || versions.some((v) => !Number.isInteger(v) || v < 1)) {
      throw new Error('内容迁移的版本号必须是互不相同的正整数');
    }
  }

  /** 给当前 wiki 根跑一轮；正在跑就记一笔，跑完再来一轮。返回的 promise 在这一轮（含补的那轮）跑完时结束 */
  schedule(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          try {
            const root = await readSetting(this.opts.db, 'wiki_root');
            if (root) this.lastResult = await this.runFor(root);
          } catch (e) {
            this.opts.note?.({ kind: 'content-migration-failed', error: errText(e) });
          }
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** 等手上这一轮跑完（没在跑立即返回） */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  async runFor(root: string): Promise<MigrationRunResult> {
    const { db } = this.opts;
    const from = await readContentVersion(db, root);
    const result: MigrationRunResult = { root, snapshotTag: null, from, to: from, changed: [], failures: [], deferred: [] };
    const pending = this.migrations.filter((m) => m.version > from);
    if (pending.length === 0) return result;
    // 根目录不在（外接盘没插、被删了）：什么都不动，下次再看
    const stat = await fs.stat(root).catch(() => null);
    if (!stat?.isDirectory()) return result;

    const t0 = performance.now();
    const uiLanguage: UiLanguage = /^en/i.test((await readSetting(db, 'ui_language')) ?? '') ? 'en' : 'zh';
    let advancing = true;
    for (const migration of pending) {
      const changed: string[] = [];
      const failures: Array<{ rel: string | null; error: string }> = [];
      const ctx = this.contextFor(root, uiLanguage, changed, failures);
      if (migration.ready && !(await migration.ready(ctx))) {
        result.deferred.push(migration.id);
        advancing = false;
        continue;
      }
      if (!result.snapshotTag) {
        try {
          result.snapshotTag = await this.snapshot(root, migration.version);
        } catch (e) {
          // 没有回滚点不改写用户文件：整轮停下，版本不动
          result.failures.push({ migration: migration.id, rel: null, error: `迁移前打回滚点失败：${errText(e)}` });
          break;
        }
      }
      try {
        await migration.run(ctx);
      } catch (e) {
        failures.push({ rel: null, error: errText(e) });
      }
      if (changed.length > 0) await wikiCommit(root, null, migration.commitMessage).catch(() => {});
      result.changed.push(...changed);
      result.failures.push(...failures.map((f) => ({ migration: migration.id, ...f })));
      if (failures.length > 0) advancing = false;
      if (advancing) {
        await writeSetting(db, CONTENT_VERSION_KEY_PREFIX + root, String(migration.version));
        result.to = migration.version;
      }
    }

    if (result.changed.length > 0) this.opts.bus.resync('wiki', 'content-migration');
    this.opts.note?.({
      kind: 'content-migrated',
      from: result.from,
      to: result.to,
      changed: result.changed.length,
      failed: result.failures.length,
      deferred: result.deferred,
      ms: Math.round(performance.now() - t0),
      ...(result.snapshotTag ? { snapshotTag: result.snapshotTag } : {}),
    });
    for (const f of result.failures.slice(0, 20)) {
      this.opts.note?.({ kind: 'content-migration-failed', migration: f.migration, rel: f.rel, error: f.error });
    }
    return result;
  }

  /** 迁移前回滚点：提交现状、打 `pre-content-migration-v<版本>` 标签（版本 = 这一轮第一个要跑的迁移） */
  private snapshot(root: string, version: number): Promise<string> {
    // i18n-exception: git 提交信息与标签名是数据
    return wikiSnapshotTag(root, `pre-content-migration-v${version}`, `wiki: 内容迁移 v${version} 之前的回滚点`);
  }

  private contextFor(
    root: string,
    uiLanguage: UiLanguage,
    changed: string[],
    failures: Array<{ rel: string | null; error: string }>,
  ): MigrationContext {
    const { db, intents } = this.opts;
    let scan: Promise<WikiScan> | null = null;
    const readFile = async (rel: string) => {
      try {
        return await wikiReadFile(root, rel);
      } catch {
        return null;
      }
    };
    return {
      root,
      uiLanguage,
      async isLayoutV2() {
        const v = await readSetting(db, LAYOUT_V2_KEY_PREFIX + root);
        return !!v && v !== '0' && v !== 'false';
      },
      scan: () => (scan ??= scanWiki(root)),
      readFile,
      async writeFile(rel, content) {
        await wikiWriteFile(root, rel, content, false);
        changed.push(rel);
      },
      async rewrite(rel, transform) {
        try {
          const before = await wikiReadFile(root, rel);
          const after = transform(before);
          if (await rewritePage({ db, intents }, root, rel, before, after, transform)) changed.push(rel);
        } catch (e) {
          failures.push({ rel, error: errText(e) });
        }
      },
    };
  }
}

/** 列树、读全部候选页、认出页面类型。读不出的页记下跳过 */
export async function scanWiki(root: string): Promise<WikiScan> {
  const tree = await wikiListTree(root);
  const { rels, topicDirs } = candidatePageRels(tree);
  const pages = new Map<string, ScannedPage>();
  const readFailures: string[] = [];
  for (const rel of rels) {
    let text: string;
    try {
      text = await wikiReadFile(root, rel);
    } catch {
      readFailures.push(rel);
      continue;
    }
    const page = classifyPage(rel, text, topicDirs);
    if (page) pages.set(rel, page);
  }
  return { pages, readFailures };
}
