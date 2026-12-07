/**
 * 诊断日志目录：正式版 <数据目录>/logs，开发版 <数据目录>/dev-logs/diag（两边数据目录相同，分开免得混）。
 * 主进程算好交给知识库服务进程（环境变量 WENJI_DIAG_DIR），服务是唯一写入方。
 */
import path from 'node:path';
import { app } from 'electron';
import { getAppDataDir } from '@reading/core/paths';

export function diagDir(): string {
  return path.join(getAppDataDir(), ...(app.isPackaged ? ['logs'] : ['dev-logs', 'diag']));
}
