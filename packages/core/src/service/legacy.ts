/**
 * 过渡期的老通道（契约之外，名字以 `x.` 开头）：界面的裸 SQL 与少数纯数据命令，任务 6 起由服务进程接待，
 * 不再经主进程。任务 16 去掉界面裸 SQL 后整组删掉。
 *
 *   x.sql.load     { url }            界面 getDb() 的握手（只认 sqlite:reading-sby.db）
 *   x.sql.select   { sql, params }
 *   x.sql.execute  { sql, params }    无参数时可以一次执行多条语句（界面跑迁移靠它）
 *   x.cmd          { cmd, args }      下面 SERVICE_COMMANDS 里的原 Tauri 命令，名字与参数原样沿用
 */

/** 搬进服务进程的原 Tauri 命令（界面 invoke 这些名字时，预加载脚本直接发给服务，不经主进程） */
export const SERVICE_COMMANDS = [
  'db_execute_batch',
  'db_backup',
  'write_chapter_phase1',
  'write_chunk_embeddings_batch',
  'search_similar_chunks',
  'search_chunks_fts',
  'backfill_chunk_fts',
  'update_chunk_contexts_batch',
  'delete_book_with_degrade',
  'delete_topic_with_degrade',
  'move_book_to_topic',
] as const;
export type ServiceCommand = (typeof SERVICE_COMMANDS)[number];

const COMMAND_SET: ReadonlySet<string> = new Set(SERVICE_COMMANDS);
export function isServiceCommand(cmd: string): cmd is ServiceCommand {
  return COMMAND_SET.has(cmd);
}

export const APP_DB_URL = 'sqlite:reading-sby.db';
