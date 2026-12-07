/**
 * system 领域：system.info / system.backup。
 *
 * system.setWikiRoot（换根要重建索引、重启文件监听）跟 wiki 索引在一起（service/node/wikiHandlers.ts，任务 9a）；
 * jobs.*（后台任务登记，任务 B3）在 service/node/jobs.ts。
 */
import type { PartialHandlers } from '../api/client.js';
import { API_VERSION } from '../api/version.js';
import type { SqlExecutor } from '../db/types.js';
import { settingsRepo } from './settings.js';

export interface SystemDeps {
  db: SqlExecutor;
  appVersion: string;
  /** 服务是否就绪（库打开、意图日志恢复完） */
  isReady(): boolean;
  /** 把主库备份到备份目录，返回备份文件绝对路径 */
  backup(): Promise<string>;
}

export function createSystemHandlers(deps: SystemDeps): PartialHandlers {
  const settings = settingsRepo(deps.db);
  return {
    'system.info': async () => {
      const rows = await deps.db
        .select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1')
        .catch(() => [] as Array<{ version: number }>);
      const s = await settings.getMany(['wiki_root', 'ui_language']);
      return {
        apiVersion: API_VERSION,
        appVersion: deps.appVersion,
        dbVersion: Number(rows[0]?.version ?? 0),
        wikiRoot: (s.wiki_root as string | null) ?? null,
        // 没显式选过 = 跟随系统，服务这边按中文报（界面另有自己的系统语言探测）
        uiLanguage: (s.ui_language as 'zh' | 'en' | null) ?? 'zh',
        ready: deps.isReady(),
      };
    },
    'system.backup': async () => ({ path: await deps.backup() }),
  };
}
