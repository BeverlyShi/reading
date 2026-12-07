/**
 * 没有知识库服务进程时（单元测试）进程内 handler 用的数据库连接。
 *
 * 界面不再有数据库连接（架构 v2 任务 B5 删了预加载的 db.* 通道）：Electron 里数据一律经服务，浏览器预览没有库。
 * 这里默认直接报错；测试用 vi.mock('@/services/api/inProcessDb') 换成内存假库或 node:sqlite。
 */
import type { SqlExecutor } from '@reading/core/db';

export function inProcessDb(): Promise<SqlExecutor> {
  return Promise.reject(new Error('No knowledge service: the UI has no database connection of its own (tests: mock @/services/api/inProcessDb)'));
}
