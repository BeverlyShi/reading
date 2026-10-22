import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { KEEP_RECENT_TOKENS } from '../agent.js';
import { piConfigDir, readPiSettings, skillsDir } from '../config.js';
import { systemPrompt } from '../prompt.js';

describe('助手配置目录 .pi', () => {
  it('系统提示词 = SYSTEM(.en).md 正文 + 空行 + 日期那一行', () => {
    const now = new Date(2026, 9, 22, 10, 0, 0);
    for (const [lang, file, tail] of [
      ['zh', 'SYSTEM.md', /\n\n今天是 2026-10-22（本机时区 [^）]+）。界面语言：中文。$/],
      ['en', 'SYSTEM.en.md', /\n\nToday is 2026-10-22 \(local time zone [^)]+\)\. Interface language: English\.$/],
    ] as const) {
      const base = readFileSync(join(piConfigDir(), file), 'utf8').replace(/\r?\n$/, '');
      const prompt = systemPrompt(lang, now);
      expect(prompt.startsWith(`${base}\n\n`)).toBe(true);
      expect(prompt).toMatch(tail);
    }
  });

  it('skills 目录里有速递和交互模块两本 skill', () => {
    for (const name of ['daily-briefing', 'interactive-modules']) {
      expect(existsSync(join(skillsDir(), name, 'SKILL.md')), name).toBe(true);
    }
  });

  it('settings.json 的 keepRecentTokens 与导出的 KEEP_RECENT_TOKENS 一致', () => {
    const settings = readPiSettings();
    expect(settings.compaction.keepRecentTokens).toBe(KEEP_RECENT_TOKENS);
    expect(settings.compaction.enabled).toBe(true);
    expect(settings.retry).toEqual({ enabled: true, maxRetries: 3 });
  });
});
