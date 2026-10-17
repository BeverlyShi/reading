/**
 * paths.ts — 助手自己的目录，都在 app 数据目录的 agent/ 下，不进 wiki。
 *
 *  - agent/pi        Pi 的配置目录（PI_CODING_AGENT_DIR）：和用户电脑上自己装的 ~/.pi 隔开；
 *                    rg / fd 也从这里的 bin/ 找（打包时放进来）
 *  - agent/sessions  对话记录，一个会话一个 JSONL 文件
 */

import { join } from 'node:path';

import { getAppDataDir } from '@reading/core/paths';

export function agentHome(dataDir: string = getAppDataDir()): string {
  return join(dataDir, 'agent');
}

export function piAgentDir(dataDir?: string): string {
  return join(agentHome(dataDir), 'pi');
}

export function sessionsDir(dataDir?: string): string {
  return join(agentHome(dataDir), 'sessions');
}
