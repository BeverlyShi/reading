/**
 * AgentLabPage/__tests__/systemPrompt.test.ts — 预设机制 + 与生产模板打通
 *
 * Lab 不再有自己的模板与解析器：这里断言的是「默认预设 == 生产模板」以及「面板里存下来的
 * 模板能被生产解析器吃进去」——占位符替换本身的行为由 agent/agentSystemPrompt 的单测覆盖。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_OUTLINE_SECTION,
  DEFAULT_PRESET_NAME,
  DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  deletePreset,
  getPreset,
  listPresets,
  productionTemplateHash,
  savePreset,
} from '../systemPrompt';
import {
  AGENT_SYSTEM_PROMPT_TEMPLATE,
  OUTLINE_WORKFLOW_SECTION,
  buildAgentSystemPrompt,
} from '@/services/agentV2/agent/agentSystemPrompt';
import { fnv1a } from '@/services/agentV2/research/actionId';
import { assembleTaskPacket } from '@/services/agentV2/agent/contextAssembly';

beforeEach(() => {
  localStorage.clear();
});

function labPacket() {
  return assembleTaskPacket({
    question: '福贵最后剩下什么？',
    books: [{ bookId: 'b1', title: '活着', author: '余华' }],
    // 书目段只列眼前的书，Lab 自由模式按单书阅读器口径拼（同 labEnvironment）
    environment: { kind: 'reader', bookTitle: '活着', bookId: 'b1', author: '余华' },
    taskScope: { topicIds: [], bookIds: [], mode: 'library' },
    retrievalGrant: { allowedBookIds: ['b1'],
    preferredBookIds: ['b1'], webAllowed: true },
    researchSessionId: 'agent-lab:test',
    conversationId: 'agent-lab',
  });
}

describe('Lab 模板与生产模板打通', () => {
  it('默认模板就是生产模板本身', () => {
    expect(DEFAULT_SYSTEM_PROMPT_TEMPLATE).toBe(AGENT_SYSTEM_PROMPT_TEMPLATE);
  });

  it('「默认」预设取出来的模板同源于生产常量（生产口径跑的就是它）', () => {
    expect(getPreset(DEFAULT_PRESET_NAME)!.template).toBe(AGENT_SYSTEM_PROMPT_TEMPLATE);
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
    expect(prompt).not.toContain('福贵最后剩下什么？');
    expect(prompt).toMatch(/不要.*展示.*思考过程/);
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
    expect(found).toMatchObject({ name: '我的预设', template: '自定义模板 {{bookContext}}' });
    expect(listPresets().map(p => p.name)).toEqual([DEFAULT_PRESET_NAME, '我的预设']);
  });

  it('同名另存为覆盖旧内容', () => {
    savePreset('A', 'v1');
    savePreset('A', 'v2');
    expect(listPresets().filter(p => p.name === 'A').map(p => p.template)).toEqual(['v2']);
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

describe('预设的提炼纪律段', () => {
  it('默认纪律段就是生产那一段', () => {
    expect(DEFAULT_OUTLINE_SECTION).toBe(OUTLINE_WORKFLOW_SECTION);
  });

  it('自定义纪律段随预设存取往返一致', () => {
    savePreset('提炼实验 A', '模板', '纪律段（实验版）');
    expect(getPreset('提炼实验 A')!.outlineSection).toBe('纪律段（实验版）');
  });

  it('纪律段与生产逐字相同时不落盘（缺省即生产那一段，不存冗余副本）', () => {
    savePreset('只改模板', '模板', DEFAULT_OUTLINE_SECTION);
    expect(getPreset('只改模板')!.outlineSection).toBeUndefined();
  });

  it('旧数据没有 outlineSection 字段照常读出', () => {
    localStorage.setItem(
      'agentLab.systemPromptPresets',
      JSON.stringify([{ name: '历史预设', template: '老模板' }]),
    );
    expect(getPreset('历史预设')).toMatchObject({ name: '历史预设', template: '老模板' });
  });
});

describe('预设的基线模板 stale 判定', () => {
  it('刚存下的预设记住当前生产模板哈希，不判 stale', () => {
    savePreset('新预设', '改过的模板');
    const preset = listPresets().find(p => p.name === '新预设')!;
    expect(preset.baseTemplateHash).toBe(productionTemplateHash());
    expect(preset.stale).toBe(false);
  });

  it('基线哈希对不上（生产模板已变更）即判 stale', () => {
    localStorage.setItem(
      'agentLab.systemPromptPresets',
      JSON.stringify([{ name: '旧预设', template: '老模板', baseTemplateHash: 'deadbeef' }]),
    );
    expect(listPresets().find(p => p.name === '旧预设')!.stale).toBe(true);
  });

  it('没有基线哈希的历史预设不判 stale（判不出来就不吓唬人）', () => {
    localStorage.setItem(
      'agentLab.systemPromptPresets',
      JSON.stringify([{ name: '历史预设', template: '老模板' }]),
    );
    expect(listPresets().find(p => p.name === '历史预设')!.stale).toBe(false);
  });

  it('基线哈希把提炼纪律段也算进去：只按模板算的旧哈希判 stale', () => {
    expect(productionTemplateHash()).toBe(fnv1a(`${AGENT_SYSTEM_PROMPT_TEMPLATE} ${OUTLINE_WORKFLOW_SECTION}`));
    localStorage.setItem(
      'agentLab.systemPromptPresets',
      JSON.stringify([{
        name: '只按模板算基线的预设',
        template: '改过的模板',
        baseTemplateHash: fnv1a(AGENT_SYSTEM_PROMPT_TEMPLATE),
      }]),
    );
    expect(listPresets().find(p => p.name === '只按模板算基线的预设')!.stale).toBe(true);
  });

  it('默认预设永远不带 stale 标记', () => {
    savePreset('X', 'tpl');
    expect(listPresets()[0].stale).toBeUndefined();
  });
});
