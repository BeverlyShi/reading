/**
 * sessionUiHelpers.test.ts — 多 Session 列表的展示规则（标题派生 / 相对时间 / 分组 / 流式归属）
 */
import { describe, it, expect } from 'vitest';
import {
  deriveSessionTitle,
  relativeTime,
  groupSessions,
  shouldApplyStreamUpdate,
} from '../sessionUiHelpers';
import type { AgentSessionMeta } from '@/services/agentV2/persistence/sessionStore';

/** 固定「现在」= 2026-08-13 10:00（本地时区），分组按自然日算，用本地构造避免时区漂移 */
const NOW = new Date(2026, 7, 13, 10, 0, 0).getTime();

function meta(id: string, lastActive: number): AgentSessionMeta {
  return {
    id,
    title: `会话 ${id}`,
    createdAt: new Date(lastActive).toISOString(),
    lastActiveAt: new Date(lastActive).toISOString(),
  };
}

describe('deriveSessionTitle', () => {
  it('去掉问号句号与换行、压掉连续空白', () => {
    expect(deriveSessionTitle('糖、血清素与焦虑的关系？')).toBe('糖、血清素与焦虑的关系');
    expect(deriveSessionTitle('  多行\n提问   里的  空白 ')).toBe('多行 提问 里的 空白');
  });

  it('超过 18 字截断加省略号', () => {
    const long = '一二三四五六七八九十一二三四五六七八九十';
    expect(deriveSessionTitle(long)).toBe('一二三四五六七八九十一二三四五六七八…');
    expect(deriveSessionTitle('一二三四五六七八九十一二三四五六七八')).toBe('一二三四五六七八九十一二三四五六七八');
  });

  it('全是标点 / 空串时给兜底标题，不出无名会话', () => {
    expect(deriveSessionTitle('？？！')).toBe('新对话');
    expect(deriveSessionTitle('   ')).toBe('新对话');
  });
});

describe('relativeTime', () => {
  const at = (ms: number) => new Date(NOW - ms).toISOString();

  it('一小时内给「刚刚 / N 分钟前」', () => {
    expect(relativeTime(at(30_000), NOW)).toBe('刚刚');
    expect(relativeTime(at(20 * 60_000), NOW)).toBe('20 分钟前');
  });

  it('当天给时分，昨天与本周给天数，超过一周给月日', () => {
    // 当天但超过一小时：给时分（一小时内归上面那条「N 分钟前」）
    expect(relativeTime(new Date(2026, 7, 13, 2, 5).toISOString(), NOW)).toBe('02:05');
    expect(relativeTime(new Date(2026, 7, 12, 22, 0).toISOString(), NOW)).toBe('昨天');
    expect(relativeTime(new Date(2026, 7, 10, 22, 0).toISOString(), NOW)).toBe('3 天前');
    expect(relativeTime(new Date(2026, 7, 5, 22, 0).toISOString(), NOW)).toBe('8月5日');
  });

  it('时间坏掉时给空串，不渲染 NaN', () => {
    expect(relativeTime('不是时间', NOW)).toBe('');
  });
});

describe('groupSessions', () => {
  it('按自然日分三组，空组不返回，组内顺序原样保留', () => {
    const sessions = [
      meta('a', NOW - 60_000),                             // 今天
      meta('b', new Date(2026, 7, 13, 1, 0).getTime()),    // 今天（凌晨）
      meta('c', new Date(2026, 7, 12, 23, 0).getTime()),   // 昨天
      meta('d', new Date(2026, 7, 1, 12, 0).getTime()),    // 更早
    ];
    const groups = groupSessions(sessions, NOW);
    expect(groups.map(g => g.key)).toEqual(['today', 'week', 'earlier']);
    expect(groups[0].sessions.map(s => s.id)).toEqual(['a', 'b']);
    expect(groups[1].sessions.map(s => s.id)).toEqual(['c']);
    expect(groups[2].sessions.map(s => s.id)).toEqual(['d']);
  });

  it('只有今天的会话时不返回空的「过去 7 天 / 更早」', () => {
    expect(groupSessions([meta('a', NOW - 1000)], NOW).map(g => g.label)).toEqual(['今天']);
    expect(groupSessions([], NOW)).toEqual([]);
  });

  it('时间坏掉的行归到「更早」，不许从列表里消失', () => {
    const broken = { ...meta('x', NOW), lastActiveAt: '' };
    const groups = groupSessions([broken], NOW);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe('earlier');
  });
});

describe('shouldApplyStreamUpdate', () => {
  it('人还在发起会话里才放行；切走了一律拦下', () => {
    expect(shouldApplyStreamUpdate('s-1', 's-1')).toBe(true);
    expect(shouldApplyStreamUpdate('s-1', 's-2')).toBe(false);
    // 没有登记归属的轮次（刚挂载 / 无进行中）照常放行
    expect(shouldApplyStreamUpdate(null, 's-2')).toBe(true);
  });
});
