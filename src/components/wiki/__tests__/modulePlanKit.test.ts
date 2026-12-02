import { describe, expect, it } from 'vitest';
import { mondayOf, planSchedule, unitStatus, weekOfToday } from '../modulePlanKit';

describe('学习计划组件的计算', () => {
  it('单元按周对齐：每个单元从新的一周开始，占 ceil(小时 / 每周小时) 周', () => {
    const schedule = planSchedule({
      startDate: '2026-12-02', // 周三
      hoursPerWeek: 6,
      units: [
        { id: 'u1', title: 'A', hours: 6 },
        { id: 'u2', title: 'B', hours: 13 },
        { id: 'u3', title: 'C', hours: 0 },
      ],
    });
    expect(schedule.units.map(s => [s.startWeek, s.endWeek])).toEqual([[1, 1], [2, 4], [5, 5]]);
    expect(schedule.totalWeeks).toBe(5);
    // 第 1 周从开始日期所在周的周一算起
    expect(schedule.monday?.getDate()).toBe(30);
    expect(schedule.monday?.getMonth()).toBe(10);
  });

  it('没有开始日期时周一为空、今天算第 0 周；开始后按周数', () => {
    expect(planSchedule({ units: [] }).monday).toBeNull();
    const schedule = planSchedule({ startDate: '2026-12-07', hoursPerWeek: 5, units: [{ id: 'u1', title: 'A', hours: 5 }] });
    expect(weekOfToday(schedule, new Date(2026, 11, 6))).toBe(0);
    expect(weekOfToday(schedule, new Date(2026, 11, 7))).toBe(1);
    expect(weekOfToday(schedule, new Date(2026, 11, 20))).toBe(2);
    expect(weekOfToday(schedule, new Date(2026, 11, 21))).toBe(3);
  });

  it('周日算在那一周里', () => {
    const sunday = new Date(2026, 11, 6);
    expect(mondayOf(sunday).getDate()).toBe(30);
  });

  it('单元状态：手动完成优先，其次看批改任务', () => {
    expect(unitStatus('u1', {})).toBe('todo');
    expect(unitStatus('u1', { 'grade-u1': { status: 'running', startedAt: Date.now() } })).toBe('grading');
    expect(unitStatus('u1', { 'grade-u1': { status: 'done', result: { verdict: 'pass' } } })).toBe('passed');
    expect(unitStatus('u1', { 'grade-u1': { status: 'done', result: { verdict: 'revise' } } })).toBe('revise');
    expect(unitStatus('u1', { 'grade-u1': { status: 'done', result: { verdict: 'revise' } }, 'manual-u1': { at: 1 } })).toBe('manual');
    // 批改结果形状不对，当作没交
    expect(unitStatus('u1', { 'grade-u1': { status: 'done', result: 'ok' } })).toBe('todo');
  });

  it('超过 10 分钟还在批改中的任务当作失败', () => {
    const stale = { 'grade-u1': { status: 'running', startedAt: Date.now() - 11 * 60 * 1000 } };
    expect(unitStatus('u1', stale)).toBe('todo');
  });
});
