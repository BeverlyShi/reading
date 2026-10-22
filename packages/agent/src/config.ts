/**
 * config.ts — 助手的配置目录（按 Pi 的命名放在 packages/agent/.pi/）：系统提示词、Pi 设置、skill。
 *
 *   SYSTEM.md / SYSTEM.en.md   系统提示词开头段（中文 / 英文），运行信息那一行由 prompt.ts 在代码里拼
 *   settings.json              Pi 原生设置键（自动整理、重试），按模型算的 modelOverrides 由 agent.ts 合并进去
 *   skills/                    助手和插件共用的 skill，每本一个文件夹（插件打包也从这里取）
 *
 * 不把 Pi 的 agentDir 指到这里：Pi 的原生发现还会读 wiki 根目录的 .pi/skills，而且会往 agentDir 里写东西。
 * 所以 agentDir 仍是 app 数据目录下的 agent/pi，这里的内容由我们读出来再喂给 Pi。
 *
 * 打包后的 app 由主进程用 WENJI_PI_DIR 指到随包的 resources/pi-config；没设时按源码位置找（本文件在 packages/agent/src/）
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Lang } from './prompt.js';

const PI_CONFIG_DIR = process.env.WENJI_PI_DIR?.trim()
  || resolve(dirname(fileURLToPath(import.meta.url)), '../.pi');

/** settings.json 里用到的 Pi 设置；其余键原样透传 */
export interface PiSettings {
  compaction: { enabled: boolean; keepRecentTokens: number; [key: string]: unknown };
  retry: { enabled: boolean; maxRetries: number; [key: string]: unknown };
  [key: string]: unknown;
}

export function piConfigDir(): string {
  return PI_CONFIG_DIR;
}

export function skillsDir(): string {
  return join(PI_CONFIG_DIR, 'skills');
}

const promptCache = new Map<Lang, string>();

/** 系统提示词开头段。文件按惯例以换行结尾，这里去掉末尾那一个换行，拼接结果才与原来写在代码里时逐字相同 */
export function readSystemPromptBase(lang: Lang): string {
  let text = promptCache.get(lang);
  if (text === undefined) {
    text = readFileSync(join(PI_CONFIG_DIR, lang === 'en' ? 'SYSTEM.en.md' : 'SYSTEM.md'), 'utf8').replace(/\r?\n$/, '');
    promptCache.set(lang, text);
  }
  return text;
}

let settingsCache: PiSettings | null = null;

export function readPiSettings(): PiSettings {
  settingsCache ??= JSON.parse(readFileSync(join(PI_CONFIG_DIR, 'settings.json'), 'utf8')) as PiSettings;
  return settingsCache;
}
