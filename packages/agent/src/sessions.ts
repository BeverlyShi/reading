/**
 * sessions.ts — 会话库：列表、改名、删除。
 *
 * 会话是 Pi 的 JSONL 文件，一个会话一个，放在 app 数据目录 agent/sessions，不进 wiki；用户不删就一直留着。
 * Pi 不自动起标题：用户改过名用名字，没改过用第一句话。删除就是删文件（Pi 没有删除接口），会话里用到的附件目录一起删。
 */

import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { attachmentIdsIn, splitAttachmentBlock, splitContextBlock, splitQuoteBlock, splitSkillBlock } from '@reading/core/agent';

import { loadPi } from './agent.js';
import { isInside } from './extensions/guard.js';
import { attachmentsDir, sessionsDir } from './paths.js';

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
  // 只发了引用 / 附件的一句：用引用的原文、第一个附件的名字；点名技能的一句用技能段后面的话，只点了技能就用技能名
  const { skill, text: afterSkill } = splitSkillBlock(firstMessage);
  const split = splitAttachmentBlock(afterSkill);
  const { text: afterQuote, quote } = splitQuoteBlock(split.text);
  const { text } = splitContextBlock(afterQuote);
  const first = (text || quote?.text || split.attachments[0]?.name || skill || '').replace(/\s+/g, ' ').trim();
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
  const file = assertSessionFile(path, dataDir);
  const ids = attachmentIdsIn(await readFile(file, 'utf8').catch(() => ''));
  const root = attachmentsDir(dataDir);
  await Promise.all([...ids].map(id => rm(join(root, id), { recursive: true, force: true })));
  await rm(file, { force: true });
}
