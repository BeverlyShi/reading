/**
 * sessions.ts — 会话库：列表、改名、删除。
 *
 * 会话是 Pi 的 JSONL 文件，一个会话一个，放在 app 数据目录 agent/sessions，不进 wiki；用户不删就一直留着。
 * Pi 不自动起标题：用户改过名用名字，没改过用第一句话。删除就是删文件（Pi 没有删除接口）。
 */

import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';

import { loadPi } from './agent.js';
import { isInside } from './guard.js';
import { sessionsDir } from './paths.js';

export interface SessionSummary {
  path: string;
  id: string;
  title: string;
  created: Date;
  modified: Date;
  messageCount: number;
}

const TITLE_MAX = 40;

export function sessionTitle(name: string | undefined, firstMessage: string, lang: 'zh' | 'en' = 'zh'): string {
  const named = name?.trim();
  if (named) return named;
  const first = firstMessage.replace(/\s+/g, ' ').trim();
  if (!first) return lang === 'en' ? 'New chat' : '新对话';
  return first.length > TITLE_MAX ? `${first.slice(0, TITLE_MAX)}…` : first;
}

/** 最近改动的在前 */
export async function listSessions(dataDir?: string, lang: 'zh' | 'en' = 'zh'): Promise<SessionSummary[]> {
  const dir = sessionsDir(dataDir);
  if (!existsSync(dir)) return [];
  const pi = await loadPi(dataDir);
  const infos = await pi.SessionManager.listAll(dir);
  return infos
    .map(info => ({
      path: info.path,
      id: info.id,
      title: sessionTitle(info.name, info.firstMessage, lang),
      created: info.created,
      modified: info.modified,
      messageCount: info.messageCount,
    }))
    .sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

/** 只认会话目录里的文件，别的路径一律拒绝 */
function assertSessionFile(path: string, dataDir?: string): string {
  const abs = resolve(path);
  if (!abs.endsWith('.jsonl') || !isInside(abs, sessionsDir(dataDir)) || abs === resolve(sessionsDir(dataDir))) {
    throw new Error(`不是助手的会话文件：${path}`);
  }
  return abs;
}

export async function renameSession(path: string, name: string, dataDir?: string): Promise<void> {
  const file = assertSessionFile(path, dataDir);
  const trimmed = name.trim();
  if (!trimmed) throw new Error('会话名字不能为空');
  const pi = await loadPi(dataDir);
  pi.SessionManager.open(file, sessionsDir(dataDir)).appendSessionInfo(trimmed);
}

export async function deleteSession(path: string, dataDir?: string): Promise<void> {
  await rm(assertSessionFile(path, dataDir), { force: true });
}
