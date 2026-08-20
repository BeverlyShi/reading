/**
 * skillPresetStore.test.ts — skill 预设 + 「应用到实际链路」的覆盖层
 *
 * 覆盖：
 *   - 预设的保存 / 列出 / 同名覆盖 / 删除
 *   - 覆盖是快照：删掉来源预设不影响生效的覆盖；clear 后回到 null
 *   - localStorage 内容损坏时静默回落（[] / null），不抛错
 *   - 两个 skillId 的数据互不串扰
 *   - 提炼 skill 的三层优先级：显式 outlineSection > 生效覆盖 > 代码常量
 */

import { describe, it, expect, beforeEach } from 'vitest';

import {
  applySkillOverride,
  clearSkillOverride,
  deleteSkillPreset,
  getActiveSkillOverride,
  listSkillPresets,
  saveSkillPreset,
} from '../src/services/prompts/skills/skillPresetStore';
import { assembleTaskPacket } from '../src/services/agentV2/agent/contextAssembly';
import {
  OUTLINE_WORKFLOW_SECTION, buildAgentSystemPrompt,
} from '../src/services/agentV2/agent/agentSystemPrompt';

beforeEach(() => {
  localStorage.clear();
});

describe('skillPresetStore · 预设', () => {
  it('保存后能列出；同名再存即覆盖（id 不变）', () => {
    expect(listSkillPresets('articleWriting')).toEqual([]);

    const first = saveSkillPreset('articleWriting', '短句版', '少写形容词');
    expect(listSkillPresets('articleWriting')).toHaveLength(1);
    expect(listSkillPresets('articleWriting')[0]?.text).toBe('少写形容词');

    const again = saveSkillPreset('articleWriting', '短句版', '一句话不超过二十字');
    const listed = listSkillPresets('articleWriting');
    expect(listed).toHaveLength(1);
    expect(again.id).toBe(first.id);
    expect(listed[0]?.text).toBe('一句话不超过二十字');

    saveSkillPreset('articleWriting', '长句版', '可以铺陈');
    expect(listSkillPresets('articleWriting').map(p => p.name)).toEqual(['短句版', '长句版']);
  });

  it('删除只摘掉那一条', () => {
    const a = saveSkillPreset('articleWriting', 'A', 'a');
    saveSkillPreset('articleWriting', 'B', 'b');
    deleteSkillPreset('articleWriting', a.id);
    expect(listSkillPresets('articleWriting').map(p => p.name)).toEqual(['B']);
  });

  it('两个 skill 分键存，互不串扰', () => {
    saveSkillPreset('articleWriting', '写作预设', 'w');
    saveSkillPreset('outlineExtraction', '提炼预设', 'o');
    expect(listSkillPresets('articleWriting').map(p => p.name)).toEqual(['写作预设']);
    expect(listSkillPresets('outlineExtraction').map(p => p.name)).toEqual(['提炼预设']);

    applySkillOverride('articleWriting', listSkillPresets('articleWriting')[0]!);
    expect(getActiveSkillOverride('articleWriting')?.text).toBe('w');
    expect(getActiveSkillOverride('outlineExtraction')).toBeNull();
  });
});

describe('skillPresetStore · 生效覆盖', () => {
  it('应用写入快照；删掉来源预设覆盖仍在；clear 后回 null', () => {
    const preset = saveSkillPreset('outlineExtraction', '实验版', '能不写就不写');
    applySkillOverride('outlineExtraction', preset);

    const active = getActiveSkillOverride('outlineExtraction');
    expect(active?.presetName).toBe('实验版');
    expect(active?.text).toBe('能不写就不写');
    expect(typeof active?.appliedAt).toBe('number');

    // 快照与预设列表解耦：改预设文本、删预设都不动已经生效的那一份
    saveSkillPreset('outlineExtraction', '实验版', '改成别的了');
    expect(getActiveSkillOverride('outlineExtraction')?.text).toBe('能不写就不写');
    deleteSkillPreset('outlineExtraction', preset.id);
    expect(listSkillPresets('outlineExtraction')).toEqual([]);
    expect(getActiveSkillOverride('outlineExtraction')?.text).toBe('能不写就不写');

    clearSkillOverride('outlineExtraction');
    expect(getActiveSkillOverride('outlineExtraction')).toBeNull();
  });

  it('存储损坏一律静默回落，不让生产链路吃到异常', () => {
    for (const bad of ['{不是 JSON', '"字符串"', '{"a":1}', 'null']) {
      localStorage.setItem('skillPresets:articleWriting', bad);
      localStorage.setItem('skillOverride:articleWriting', bad);
      expect(listSkillPresets('articleWriting')).toEqual([]);
      expect(getActiveSkillOverride('articleWriting')).toBeNull();
    }
    // 数组里混进不成形的条目：整份不作废，只丢坏的那几条
    localStorage.setItem(
      'skillPresets:articleWriting',
      JSON.stringify([{ id: 'x', name: 'ok', text: 't', savedAt: 1 }, { id: 'y' }, 3]),
    );
    expect(listSkillPresets('articleWriting').map(p => p.name)).toEqual(['ok']);
  });
});

describe('提炼 skill 的三层优先级', () => {
  const OUTLINE_PACKET_INPUT = {
    question: '福贵最后剩下了什么？',
    books: [{ bookId: 'b1', title: '活着', author: '余华' }],
    taskScope: { topicIds: [], bookIds: [], mode: 'library' as const },
    retrievalGrant: { allowedBookIds: ['b1'], preferredBookIds: ['b1'], webAllowed: true },
    researchSessionId: 'rs_1',
    conversationId: 'conv_1',
    outline: {
      topicId: 'p1',
      digest: { topicId: 'p1', outlineVersion: 1, chapters: 0, claims: 0, questions: 0, inbox: 0 },
      extraction: { topicId: 'p1', sourceMessageIds: ['m_1'] },
    },
  };

  function promptOf(opts: { outlineSection?: string } = {}) {
    return buildAgentSystemPrompt(assembleTaskPacket(OUTLINE_PACKET_INPUT), {
      currentDateLine: 'D',
      softBookPreference: false,
      ...opts,
    });
  }

  it('没有覆盖时用代码常量', () => {
    expect(promptOf()).toContain(OUTLINE_WORKFLOW_SECTION.trim());
  });

  it('有覆盖时用覆盖文本（每次调用现读，应用完不必刷新）', () => {
    const preset = saveSkillPreset('outlineExtraction', '实验版', '\n提炼纪律（覆盖版）：能不写就不写。\n');
    applySkillOverride('outlineExtraction', preset);

    const prompt = promptOf();
    expect(prompt).toContain('提炼纪律（覆盖版）：能不写就不写。');
    expect(prompt).not.toContain(OUTLINE_WORKFLOW_SECTION.trim());

    clearSkillOverride('outlineExtraction');
    expect(promptOf()).toContain(OUTLINE_WORKFLOW_SECTION.trim());
  });

  it('显式传 outlineSection（Lab 试跑）盖过生效覆盖', () => {
    const preset = saveSkillPreset('outlineExtraction', '实验版', '提炼纪律（覆盖版）');
    applySkillOverride('outlineExtraction', preset);

    const prompt = promptOf({ outlineSection: '\n提炼纪律（本次试跑）：随便写。\n' });
    expect(prompt).toContain('提炼纪律（本次试跑）：随便写。');
    expect(prompt).not.toContain('提炼纪律（覆盖版）');
  });
});
