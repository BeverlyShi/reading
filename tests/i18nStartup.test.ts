/**
 * i18nStartup.test.ts — 第一次碰到语言设置时怎么定语言：老安装（库里已有书或主题）定中文，新安装定系统语言，
 * 都写进 settings 表；表里已有选择就照它来。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  saved: null as 'zh' | 'en' | null,
  existing: false,
  writes: [] as string[],
}));

vi.mock('@/services/bookService', () => ({
  getUiLanguage: async () => db.saved,
  saveUiLanguage: async (lang: 'zh' | 'en') => { db.saved = lang; db.writes.push(lang); },
  hasExistingLibrary: async () => db.existing,
}));

import i18n, { currentUiLanguage, syncUiLanguageFromDb } from '@/i18n';

beforeEach(() => {
  db.saved = null;
  db.existing = false;
  db.writes = [];
});

afterEach(async () => {
  await i18n.changeLanguage('zh');
  localStorage.removeItem('ui_language');
});

describe('启动时定界面语言', () => {
  it('老安装、表里没有选择：定中文并写进表（系统是英文也不变英文）', async () => {
    await i18n.changeLanguage('en'); // 模拟启动时按英文系统先定成了英文
    db.existing = true;
    await syncUiLanguageFromDb();
    expect(currentUiLanguage()).toBe('zh');
    expect(db.writes).toEqual(['zh']);
    expect(localStorage.getItem('ui_language')).toBe('zh');
  });

  it('新安装、表里没有选择：沿用启动时的系统语言并写进表', async () => {
    await i18n.changeLanguage('en');
    await syncUiLanguageFromDb();
    expect(currentUiLanguage()).toBe('en');
    expect(db.writes).toEqual(['en']);
  });

  it('表里已有选择：照它切，不再改写', async () => {
    db.saved = 'en';
    db.existing = true;
    await syncUiLanguageFromDb();
    expect(currentUiLanguage()).toBe('en');
    expect(db.writes).toEqual([]);
  });
});
