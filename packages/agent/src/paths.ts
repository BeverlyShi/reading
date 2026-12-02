/**
 * paths.ts — 助手自己的目录，都在 app 数据目录的 agent/ 下，不进 wiki。
 *
 *  - agent/pi        Pi 的配置目录（PI_CODING_AGENT_DIR）：和用户电脑上自己装的 ~/.pi 隔开；
 *                    rg / fd 也从这里的 bin/ 找（打包时放进来）
 *  - agent/sessions  对话记录，一个会话一个 JSONL 文件
 *  - agent/sessions/tasks  后台任务（模块请助手做事）的会话，便于排查；聊天的会话列表只扫上一层，不收它们
 *  - agent/attachments  输入框里加的附件，一个附件一个目录（Electron 主进程存，见 desktop/agentAttachments.ts）
 *  - agent/workspace  工作区：助手写脚本、下载文件、出成品都在这里
 */

import { join } from 'node:path';

import { AGENT_ATTACHMENTS_SUBDIR } from '@reading/core/agent';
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

export function taskSessionsDir(dataDir?: string): string {
  return join(sessionsDir(dataDir), 'tasks');
}

export function attachmentsDir(dataDir: string = getAppDataDir()): string {
  return join(dataDir, ...AGENT_ATTACHMENTS_SUBDIR);
}

export function workspaceDir(dataDir?: string): string {
  return join(agentHome(dataDir), 'workspace');
}
