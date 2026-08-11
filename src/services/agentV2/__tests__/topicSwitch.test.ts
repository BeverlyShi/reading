/**
 * topicSwitch.test.ts — 「切换研究主题后仍围绕旧主题作答」的三处纯函数修复
 *
 * 覆盖：
 *  - 指代机械展开（probeBypass.expandTopicReferent）：旁路下「这个主题」直接写死成当前主题；
 *  - 环境切换标注（conversationEnv.annotateEnvSwitches）：回灌历史时在 env 边界插一条中性说明；
 *  - 历史正文剥角标（agentDriver.stripRenderedCitationMarkers）：渲染态 [C n] 不回流模型词汇表。
 */
import { describe, it, expect } from 'vitest';

import { expandTopicReferent } from '../probe/probeBypass';
import { annotateEnvSwitches, environmentTagOf, describeEnvironmentTag } from '../conversationEnv';
import { stripRenderedCitationMarkers } from '../agent/agentDriver';
import { frozenTask } from '../testing';
import { bookRef, topicRef, type FrozenTask, type ProbeContextFocus } from '../protocol';

const TOPIC_FOCUS: ProbeContextFocus = {
  currentTopic: { ref: topicRef('货币史'), label: '货币史' },
  mentionedResources: [
    { ref: bookRef('b1'), label: '《货币战争》' },
    { ref: bookRef('b2'), label: '《债》' },
  ],
};

function taskWith(userMessage: string, focus?: ProbeContextFocus): FrozenTask {
  const task = frozenTask();
  return { ...task, request: { ...task.request, userMessage, ...(focus ? { focus } : {}) } };
}

describe('expandTopicReferent · 指代机械展开', () => {
  it('主题情境 + 主题指代 → 原话后附主题名与成员书', () => {
    const expanded = expandTopicReferent(taskWith('这个主题的核心观点是什么？', TOPIC_FOCUS));
    expect(expanded).toBe(
      '这个主题的核心观点是什么？（这里的"这个主题"指用户当前所在的研究主题「货币史」，主题下的书：《货币战争》《债》）',
    );
  });

  it('指代词按命中的那一个回填，成员书为空时只写主题名', () => {
    const expanded = expandTopicReferent(taskWith('这些文章讲了什么？', {
      currentTopic: { ref: topicRef('货币史'), label: '货币史' },
    }));
    expect(expanded).toContain('这里的"这些文章"指用户当前所在的研究主题「货币史」）');
  });

  it('没有主题焦点、或问题里没有指代 → 原话不动', () => {
    expect(expandTopicReferent(taskWith('这个主题讲了什么？'))).toBe('这个主题讲了什么？');
    expect(expandTopicReferent(taskWith('《债》的主线是什么？', TOPIC_FOCUS)))
      .toBe('《债》的主线是什么？');
  });
});

describe('环境串', () => {
  it('主题优先于当前书，都没有即书架', () => {
    expect(environmentTagOf(TOPIC_FOCUS)).toBe('topic:货币史');
    expect(environmentTagOf({ currentBook: { ref: bookRef('b1'), label: '《活着》' } })).toBe('book:活着');
    expect(environmentTagOf(undefined)).toBe('shelf');
  });

  it('描述文案：主题带引号、书带书名号', () => {
    expect(describeEnvironmentTag('topic:货币史')).toBe('主题「货币史」');
    expect(describeEnvironmentTag('book:活着')).toBe('《活着》');
    expect(describeEnvironmentTag('shelf')).toBe('书架');
  });
});

describe('annotateEnvSwitches · 回灌边界标注', () => {
  const turn = (content: string, env?: string) =>
    ({ role: 'user' as const, content, ...(env ? { env } : {}) });

  it('相邻两轮 env 不同 → 在边界前插一条中性标注', () => {
    const out = annotateEnvSwitches([
      turn('旧主题的问题', 'topic:货币史'),
      turn('新主题的问题', 'topic:苦难叙事'),
    ]);
    expect(out.map(m => m.content)).toEqual([
      '旧主题的问题',
      '（用户此处从主题「货币史」切换到主题「苦难叙事」。此后的提问以新的环境为准。）',
      '新主题的问题',
    ]);
  });

  it('历史末尾与本轮环境不同 → 末尾补一条（切主题后第一问的场景）', () => {
    const out = annotateEnvSwitches([turn('旧主题的问题', 'topic:货币史')], 'topic:苦难叙事');
    expect(out).toHaveLength(2);
    expect(out[1].content).toContain('从主题「货币史」切换到主题「苦难叙事」');
  });

  it('env 相同 / 本轮同环境 → 一条标注都不插', () => {
    const out = annotateEnvSwitches(
      [turn('a', 'topic:货币史'), turn('b', 'topic:货币史')],
      'topic:货币史',
    );
    expect(out.map(m => m.content)).toEqual(['a', 'b']);
  });

  it('旧数据（env 为空）视为未知：不插标注，也不打断后续判定', () => {
    const out = annotateEnvSwitches(
      [turn('老消息'), turn('旧主题', 'topic:货币史'), turn('还是旧主题')],
      'topic:货币史',
    );
    expect(out.map(m => m.content)).toEqual(['老消息', '旧主题', '还是旧主题']);
  });
});

describe('stripRenderedCitationMarkers · 历史正文剥角标', () => {
  it('剥掉 [C n]（含空格变体），句子与换行原样保留', () => {
    expect(stripRenderedCitationMarkers('第一点是 A[C 1]。\n第二点是 B [C2]。'))
      .toBe('第一点是 A。\n第二点是 B。');
  });

  it('没有角标的正文原样返回', () => {
    expect(stripRenderedCitationMarkers('普通回答，没有角标。')).toBe('普通回答，没有角标。');
  });

  it('不误伤工具结果里的 src_N 与其他标记', () => {
    expect(stripRenderedCitationMarkers('依据 src_5 与 [E 3] 得出[C 2]'))
      .toBe('依据 src_5 与 [E 3] 得出');
  });
});
