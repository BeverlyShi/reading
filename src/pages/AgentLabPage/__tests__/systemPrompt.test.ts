/**
 * AgentLabPage/__tests__/systemPrompt.test.ts — 预设机制 + 与生产模板打通
 *
 * Lab 不再有自己的模板与解析器：这里断言的是「默认预设 == 生产模板」以及「面板里存下来的
 * 模板能被生产解析器吃进去」——占位符替换本身的行为由 agent/agentSystemPrompt 的单测覆盖。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PRESET_NAME,
  DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  deletePreset,
  getPreset,
  listPresets,
  savePreset,
} from '../systemPrompt';
import {
  AGENT_SYSTEM_PROMPT_TEMPLATE,
  buildAgentSystemPrompt,
} from '@/services/agentV2/agent/agentSystemPrompt';
import { assembleTaskPacket } from '@/services/agentV2/agent/contextAssembly';

beforeEach(() => {
  localStorage.clear();
});

function labPacket() {
  return assembleTaskPacket({
    resolvedQuestion: '福贵最后剩下什么？',
    books: [{ bookId: 'b1', title: '活着', author: '余华' }],
    researchSessionId: 'agent-lab:test',
    conversationId: 'agent-lab',
  });
}

describe('Lab 模板与生产模板打通', () => {
  it('默认模板就是生产模板本身', () => {
    expect(DEFAULT_SYSTEM_PROMPT_TEMPLATE).toBe(AGENT_SYSTEM_PROMPT_TEMPLATE);
  });

  it('默认预设的模板经生产解析器可解析出完整 system prompt', () => {
    const template = getPreset(DEFAULT_PRESET_NAME)!.template;
    const prompt = buildAgentSystemPrompt(labPacket(), {
      currentDateLine: '2026-08-11（周二）',
      softBookPreference: false,
      template,
    });
    expect(prompt).toContain('2026-08-11（周二）');
    expect(prompt).toContain('《活着》');
    expect(prompt).toContain('福贵最后剩下什么？');
    expect(prompt).not.toContain('{{');
  });

  it('面板编辑过的模板照样走生产解析器（占位符生效）', () => {
    savePreset('精简版', '今天是 {{currentDate}}。{{bookContext}}\n问题：{{resolvedQuestion}}');
    const prompt = buildAgentSystemPrompt(labPacket(), {
      currentDateLine: 'D',
      softBookPreference: false,
      template: getPreset('精简版')!.template,
    });
    expect(prompt).toBe('今天是 D。场景：用户正在读《活着》，作者 余华。\n问题：福贵最后剩下什么？');
  });
});

describe('预设存取', () => {
  it('默认预设始终在列表首位，内容来自生产模板常量', () => {
    const presets = listPresets();
    expect(presets[0]).toEqual({ name: DEFAULT_PRESET_NAME, template: AGENT_SYSTEM_PROMPT_TEMPLATE });
  });

  it('默认预设不落 localStorage', () => {
    listPresets();
    expect(localStorage.getItem('agentLab.systemPromptPresets')).toBeNull();
  });

  it('另存为与读取往返一致', () => {
    savePreset('我的预设', '自定义模板 {{bookContext}}');
    const found = getPreset('我的预设');
    expect(found).toEqual({ name: '我的预设', template: '自定义模板 {{bookContext}}' });
    expect(listPresets().map(p => p.name)).toEqual([DEFAULT_PRESET_NAME, '我的预设']);
  });

  it('同名另存为覆盖旧内容', () => {
    savePreset('A', 'v1');
    savePreset('A', 'v2');
    expect(listPresets().filter(p => p.name === 'A')).toEqual([{ name: 'A', template: 'v2' }]);
  });

  it('保存名字为「默认」时忽略，不产生新预设也不改默认模板', () => {
    savePreset(DEFAULT_PRESET_NAME, '篡改内容');
    expect(listPresets()).toEqual([{ name: DEFAULT_PRESET_NAME, template: AGENT_SYSTEM_PROMPT_TEMPLATE }]);
  });

  it('删除自定义预设', () => {
    savePreset('B', 'tpl');
    deletePreset('B');
    expect(getPreset('B')).toBeUndefined();
  });

  it('默认预设不可删除', () => {
    deletePreset(DEFAULT_PRESET_NAME);
    expect(getPreset(DEFAULT_PRESET_NAME)).toEqual({ name: DEFAULT_PRESET_NAME, template: AGENT_SYSTEM_PROMPT_TEMPLATE });
  });
});
