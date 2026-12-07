import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { KEEP_RECENT_TOKENS } from '../agent.js';
import { piConfigDir, readPiSettings, skillsDir } from '../config.js';
import { wikiRules } from '@reading/core/rules';

import { promptBase, systemPrompt, WIKI_RULES_PLACEHOLDER } from '../prompt.js';

describe('助手配置目录 .pi', () => {
  it('系统提示词 = SYSTEM(.en).md 正文（占位行换成 wiki 页面规范全文）+ 空行 + 日期那一行', () => {
    const now = new Date(2026, 9, 22, 10, 0, 0);
    for (const [lang, file, tail] of [
      ['zh', 'SYSTEM.md', /\n\n今天是 2026-10-22（本机时区 [^）]+）。界面语言：中文。$/],
      ['en', 'SYSTEM.en.md', /\n\nToday is 2026-10-22 \(local time zone [^)]+\)\. Interface language: English\.$/],
    ] as const) {
      const raw = readFileSync(join(piConfigDir(), file), 'utf8').replace(/\r?\n$/, '');
      const base = raw.split(WIKI_RULES_PLACEHOLDER).join(wikiRules(lang));
      expect(promptBase(lang)).toBe(base);
      const prompt = systemPrompt(lang, now);
      expect(prompt.startsWith(`${base}\n\n`)).toBe(true);
      expect(prompt).toContain(wikiRules(lang));
      expect(prompt).not.toContain(WIKI_RULES_PLACEHOLDER);
      expect(prompt).toMatch(tail);
    }
  });

  it('SYSTEM.md 与 SYSTEM.en.md：占位行各一处、单独成行，小节标题数量与顺序（占位所在位置）一致', () => {
    const outline = (file: string) => readFileSync(join(piConfigDir(), file), 'utf8').split('\n')
      .filter(line => line.startsWith('## ') || line.includes(WIKI_RULES_PLACEHOLDER))
      .map(line => (line.startsWith('## ') ? '##' : line));
    const zh = outline('SYSTEM.md');
    expect(zh.filter(line => line === WIKI_RULES_PLACEHOLDER)).toHaveLength(1);
    expect(outline('SYSTEM.en.md')).toEqual(zh);
  });

  it('规范收进真源后，内置提示词开头段总长不超过收之前（main 71369ac：中文 3,656 字、英文 10,064 字）', () => {
    expect(promptBase('zh').length).toBeLessThanOrEqual(3656);
    expect(promptBase('en').length).toBeLessThanOrEqual(10064);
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
