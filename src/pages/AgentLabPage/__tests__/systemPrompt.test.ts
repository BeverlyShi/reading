/**
 * AgentLabPage/__tests__/systemPrompt.test.ts — 模板占位符替换 + 预设存取（localStorage）单测
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PRESET_NAME,
  DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  deletePreset,
  getPreset,
  listPresets,
  resolvePrompt,
  savePreset,
} from '../systemPrompt';

beforeEach(() => {
  localStorage.clear();
});

describe('resolvePrompt', () => {
  it('替换已知占位符', () => {
    const out = resolvePrompt('日期 {{currentDate}}，书名《{{bookTitle}}》', {
      currentDate: '2026-08-11（周二）',
      bookTitle: '三体',
    });
    expect(out).toBe('日期 2026-08-11（周二），书名《三体》');
  });

  it('未知占位符原样保留，不报错', () => {
    const out = resolvePrompt('{{unknownVar}} 和 {{currentDate}}', {
      currentDate: 'X',
      bookTitle: 'Y',
    });
    expect(out).toBe('{{unknownVar}} 和 X');
  });

  it('无占位符时原样返回', () => {
    expect(resolvePrompt('纯文本', { currentDate: 'X', bookTitle: 'Y' })).toBe('纯文本');
  });
});

describe('预设存取', () => {
  it('默认预设始终在列表首位，内容来自代码常量', () => {
    const presets = listPresets();
    expect(presets[0]).toEqual({ name: DEFAULT_PRESET_NAME, template: DEFAULT_SYSTEM_PROMPT_TEMPLATE });
  });

  it('默认预设不落 localStorage', () => {
    listPresets();
    expect(localStorage.getItem('agentLab.systemPromptPresets')).toBeNull();
  });

  it('另存为与读取往返一致', () => {
    savePreset('我的预设', '自定义模板 {{bookTitle}}');
    const found = getPreset('我的预设');
    expect(found).toEqual({ name: '我的预设', template: '自定义模板 {{bookTitle}}' });
    expect(listPresets().map(p => p.name)).toEqual([DEFAULT_PRESET_NAME, '我的预设']);
  });

  it('同名另存为覆盖旧内容', () => {
    savePreset('A', 'v1');
    savePreset('A', 'v2');
    expect(listPresets().filter(p => p.name === 'A')).toEqual([{ name: 'A', template: 'v2' }]);
  });

  it('保存名字为「默认」时忽略，不产生新预设也不改默认模板', () => {
    savePreset(DEFAULT_PRESET_NAME, '篡改内容');
    expect(listPresets()).toEqual([{ name: DEFAULT_PRESET_NAME, template: DEFAULT_SYSTEM_PROMPT_TEMPLATE }]);
  });

  it('删除自定义预设', () => {
    savePreset('B', 'tpl');
    deletePreset('B');
    expect(getPreset('B')).toBeUndefined();
  });

  it('默认预设不可删除', () => {
    deletePreset(DEFAULT_PRESET_NAME);
    expect(getPreset(DEFAULT_PRESET_NAME)).toEqual({ name: DEFAULT_PRESET_NAME, template: DEFAULT_SYSTEM_PROMPT_TEMPLATE });
  });
});
