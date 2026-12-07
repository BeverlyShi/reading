/**
 * 界面侧 getApi() 的 settings.*（不在 Electron 里时进程内跑 core 的同一份实现）：存储格式与老数据兼容（字符串原样、其余 JSON）、不合 schema 当没设过、
 * 未登记的键被拒、写入发 setting 变更；以及 legacySettingsRows 的键白名单。用内存假库，不碰真库。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeMessage } from '@reading/core/api';

const table = new Map<string, string>();

vi.mock('@/services/api/inProcessDb', () => ({
  inProcessDb: async () => ({
    select: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('WHERE key IN')) {
        return params.filter(k => table.has(String(k))).map(k => ({ key: k, value: table.get(String(k)) }));
      }
      const key = String(params[0]);
      return table.has(key) ? [{ value: table.get(key) }] : [];
    },
    execute: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith('DELETE')) return { rowsAffected: table.delete(String(params[0])) ? 1 : 0 };
      table.set(String(params[0]), String(params[1]));
      return { rowsAffected: 1 };
    },
  }),
}));

import { __setApiForTests, getApi } from '..';
import { decodeSetting as decodeSettingValue, encodeSetting as encodeSettingValue } from '@reading/core/service';
import { deleteLegacyRow, markMigrationDone, readLegacyRow, writeLegacyRow } from '../legacySettingsRows';

beforeEach(() => {
  table.clear();
  __setApiForTests(null);
});

describe('settings 编解码', () => {
  it('老数据：裸文本字符串、数字文本、JSON 数组都能读回', () => {
    expect(decodeSettingValue('wiki_root', '/Users/me/wiki')).toBe('/Users/me/wiki');
    expect(decodeSettingValue('ui_language', 'en')).toBe('en');
    expect(decodeSettingValue('reader_font_size', '18')).toBe(18);
    expect(decodeSettingValue('transcript_pos:book-1', '12345')).toBe(12345);
    expect(decodeSettingValue('module_grant:a.md#m1', '["files","data"]')).toEqual(['files', 'data']);
    expect(decodeSettingValue('rerank_thresholds', '{"tHigh":0.3,"tLow":0.1}')).toEqual({ tHigh: 0.3, tLow: 0.1 });
  });

  it('字符串键的值碰巧像 JSON 也按原文读', () => {
    expect(decodeSettingValue('agent_model', '123')).toBe('123');
    expect(decodeSettingValue('wiki_root', 'null')).toBe('null');
  });

  it('不合 schema、没登记、没设过都当 null', () => {
    expect(decodeSettingValue('ui_language', 'fr')).toBeNull();
    expect(decodeSettingValue('reader_font_size', 'big')).toBeNull();
    expect(decodeSettingValue('no_such_key', 'x')).toBeNull();
    expect(decodeSettingValue('wiki_root', null)).toBeNull();
  });

  it('写：字符串原样，其余 JSON', () => {
    expect(encodeSettingValue('/Users/me/wiki')).toBe('/Users/me/wiki');
    expect(encodeSettingValue(1234)).toBe('1234');
    expect(encodeSettingValue(['files'])).toBe('["files"]');
  });
});

describe('getApi().call(settings.*)', () => {
  it('set → get 往返，表里存老格式；getMany 没设过的为 null', async () => {
    const api = getApi();
    await api.call('settings.set', { key: 'wiki_root', value: '/w' });
    await api.call('settings.set', { key: 'reader_font_size', value: 20 });
    expect(table.get('wiki_root')).toBe('/w');
    expect(table.get('reader_font_size')).toBe('20');
    expect(await api.call('settings.get', { key: 'wiki_root' })).toBe('/w');
    expect(await api.call('settings.getMany', { keys: ['reader_font_size', 'reader_font_family'] })).toEqual({
      reader_font_size: 20,
      reader_font_family: null,
    });
  });

  it('set / remove 发 setting 变更，seq 递增', async () => {
    const api = getApi();
    const seen: ChangeMessage[] = [];
    api.onChange(m => seen.push(m));
    await api.call('settings.set', { key: 'agent_model', value: 'deepseek' });
    await api.call('settings.remove', { key: 'agent_model' });
    expect(table.has('agent_model')).toBe(false);
    expect(seen.map(m => (m.type === 'changes' ? [m.seq, m.origin, m.changes[0]] : null))).toEqual([
      [1, 'ui', { entity: 'setting', op: 'upsert', key: 'agent_model', value: 'deepseek' }],
      [2, 'ui', { entity: 'setting', op: 'remove', key: 'agent_model' }],
    ]);
  });

  it('未登记的键、不合 schema 的值被拒（invalid_args），表不动', async () => {
    const api = getApi();
    await expect(api.call('settings.get', { key: 'wiki_layout_v2_done:/w' })).rejects.toMatchObject({ code: 'invalid_args' });
    await expect(api.call('settings.set', { key: 'ui_language', value: 'fr' })).rejects.toMatchObject({ code: 'invalid_args' });
    expect(table.size).toBe(0);
  });
});

describe('legacySettingsRows', () => {
  it('白名单内的标记与历史行可读写', async () => {
    await markMigrationDone('wiki_layout_v2_done:/w');
    expect(await readLegacyRow('wiki_layout_v2_done:/w')).toMatch(/^\d+$/);
    await writeLegacyRow('deepseek_api_key', 'sk-x');
    expect(await readLegacyRow('deepseek_api_key')).toBe('sk-x');
    await deleteLegacyRow('deepseek_api_key');
    expect(await readLegacyRow('deepseek_api_key')).toBeNull();
  });

  it('契约里的设置键与陌生键一律拒绝', async () => {
    await expect(readLegacyRow('wiki_root')).rejects.toThrow(/白名单/);
    await expect(writeLegacyRow('wiki_layout_v2_done:', 'x')).rejects.toThrow();
    await expect(writeLegacyRow('anything', 'x')).rejects.toThrow();
  });
});
