/** 每晚性能报告：和前 7 次中位数比，慢 20% 以上标红（.github/scripts/perf-nightly-report.mjs） */
import { describe, expect, it } from 'vitest';
// @ts-expect-error 纯 JS 脚本，没有类型声明
import { compare, toMarkdown } from '../.github/scripts/perf-nightly-report.mjs';

const budgets = {
  typing: { label: '打字', budget: 16, xvfbBudget: 20 },
  longTasks: { label: '长任务', budget: 0 },
  openBigPage: { label: '大页面', budget: null },
};
const run = (day: number, values: Record<string, number | null>, cpu = 'Xeon A') => ({
  meta: { at: `2026-12-${String(day).padStart(2, '0')}T19:00:00.000Z`, commit: `c${day}`, cpu, cpus: 4, memGB: 16, rounds: 3, xvfb: true },
  budgets,
  results: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v == null ? null : { value: v }])),
});

describe('perf-nightly-report', () => {
  it('比前 7 次中位数慢 20% 以上才标红，只看更早的运行', () => {
    const history = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => run(d, { typing: d <= 2 ? 100 : 30, longTasks: 0, openBigPage: 1000 }));
    const later = run(20, { typing: 999, longTasks: 0, openBigPage: 1000 });
    const cur = run(10, { typing: 37, longTasks: 0, openBigPage: 1150 });
    const { rows, regressions, basis } = compare(cur, [...history, later]);
    expect(basis.n).toBe(7); // 3–9 号，1、2 号和 20 号都不算
    expect(rows.find((r: { key: string }) => r.key === 'typing').base).toBe(30);
    expect(regressions.map((r: { key: string }) => r.key)).toEqual(['typing']); // +23%；大页面 +15% 不标
  });

  it('基线为 0 的长任务次数，这次一有就标红', () => {
    const history = [1, 2, 3].map(d => run(d, { typing: 30, longTasks: 0, openBigPage: 1000 }));
    const { regressions } = compare(run(5, { typing: 30, longTasks: 1.3, openBigPage: 1000 }), history);
    expect(regressions.map((r: { key: string }) => r.key)).toEqual(['longTasks']);
  });

  it('同型号 CPU 的历史够 3 次只和同型号比，不够就混着比', () => {
    const other = [1, 2, 3, 4].map(d => run(d, { typing: 60, longTasks: 0, openBigPage: 1000 }, 'EPYC B'));
    const same = [5, 6, 7].map(d => run(d, { typing: 30, longTasks: 0, openBigPage: 1000 }));
    const cur = run(9, { typing: 50, longTasks: 0, openBigPage: 1000 });
    const a = compare(cur, [...other, ...same]);
    expect(a.basis).toMatchObject({ n: 3, sameCpu: true });
    expect(a.regressions).toHaveLength(1);
    const b = compare(cur, [...other, ...same.slice(0, 2)]);
    expect(b.basis).toMatchObject({ n: 6, sameCpu: false });
  });

  it('历史不到 3 次只列数字不标红', () => {
    const history = [1, 2].map(d => run(d, { typing: 30, longTasks: 0, openBigPage: 1000 }));
    const cur = run(5, { typing: 90, longTasks: 3, openBigPage: 1000 });
    const cmp = compare(cur, history);
    expect(cmp.regressions).toEqual([]);
    expect(toMarkdown(cur, cmp)).toContain('不到 3 次不标红');
  });

  it('没有历史时只记数字；未测的指标不报错', () => {
    const cur = run(9, { typing: 30, longTasks: null, openBigPage: 1000 });
    const cmp = compare(cur, []);
    expect(cmp.regressions).toEqual([]);
    const md = toMarkdown(cur, cmp);
    expect(md).toContain('还没有可比的历史');
    expect(md).toContain('| 长任务 | — |');
  });
});
