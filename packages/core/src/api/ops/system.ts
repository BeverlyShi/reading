/** 服务本身：版本、wiki 根、备份、后台任务 */
import { Type } from 'typebox';

import { command, query } from '../op.js';
import { Id, JobState, Nullable, UiLanguage } from '../schema.js';

export const SYSTEM = {
  'system.info': query(
    '服务与数据的基本状况',
    Type.Object({}),
    Type.Object({
      apiVersion: Type.String(),
      appVersion: Type.String(),
      /** 数据库 schema 版本 */
      dbVersion: Type.Integer(),
      wikiRoot: Nullable(Type.String()),
      uiLanguage: UiLanguage,
      /** 服务是否已就绪（索引建好、迁移跑完）；未就绪时多数操作回 unavailable */
      ready: Type.Boolean(),
    }),
  ),
  'system.setWikiRoot': command(
    '换 wiki 根目录：重建索引、重启文件监听，完成后发 resync(all)',
    Type.Object({ path: Type.String({ minLength: 1 }) }),
    Type.Null(),
    { callers: ['ui'] },
  ),
  'system.backup': command('把数据库备份到备份目录（VACUUM INTO）', Type.Object({}), Type.Object({ path: Type.String() }), {
    callers: ['ui', 'service'],
  }),
  'jobs.list': query('进行中与最近结束的后台任务', Type.Object({}), Type.Array(JobState)),
  'jobs.cancel': command('取消一个后台任务（尽力而为）', Type.Object({ jobId: Id }), Type.Null(), { emits: ['job'] }),
} as const;
