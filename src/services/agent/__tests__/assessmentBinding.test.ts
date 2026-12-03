/**
 * assessmentBinding.test.ts — 「/单元测评」按看得见的页面找单元：结果去处、附带数据、批改还是出题（学习计划改版批 4）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const data = vi.hoisted(() => ({ files: new Map<string, unknown>(), reads: [] as string[] }));

vi.mock('@/services/wiki/topicData', () => ({
  readTopicData: async (_root: string, topic: string, name: string) => {
    data.reads.push(`${topic}/${name}`);
    const value = data.files.get(`${topic}/${name}`);
    if (value === 'broken') throw new Error('坏了');
    return value ?? null;
  },
}));
vi.mock('@/services/appContextService', () => ({ visibleWikiRels: () => ['AI/Agent 学习/02 进阶/02 进阶.md'] }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ root: '/lib' }) } }));

import { assessmentKind, findAssessmentTarget, resolveAssessmentTarget, sameBinding } from '../assessmentBinding';

const plan = {
  units: [
    { id: 'u1', title: '基础', page: '01 基础/01 基础.md', goals: [{ id: 'g1', text: '会' }] },
    { id: 'u2', title: '进阶', goals: [{ id: 'g1', text: '懂' }], materials: [{ title: 'A', url: 'https://a' }] },
  ],
};

beforeEach(() => {
  data.files.clear();
  data.reads.length = 0;
  data.files.set('AI/plans', { plans: [{ id: 'agent', folder: 'Agent 学习' }] });
  data.files.set('AI/plan-agent', plan);
  data.files.set('AI/progress-agent', {
    'page-u2': { page: '02 进阶/02 进阶.md' },
    'sheet-u2': { page: '02 进阶/02 进阶 笔记.md' },
    'choice-u2': { kind: 'notes' },
    'quiz-u2': { status: 'done', result: { prompts: [{ id: 'p1', text: '讲讲' }] } },
    'answers-u2': { p1: '我的回答' },
    'grade-u2': { status: 'running' },
  });
});

describe('resolveAssessmentTarget', () => {
  it('单元页上出题：选了写笔记 → notes-prompts，写进 progress-<计划> 的 quiz-<单元>；附带单元、页面、题目、作答', async () => {
    const target = await resolveAssessmentTarget('/lib', ['AI/Agent 学习/02 进阶/02 进阶.md'], '出 3 题');
    expect(target?.binding).toEqual({ topic: 'AI', data: 'progress-agent', key: 'quiz-u2', kind: 'notes-prompts' });
    expect(target?.context.label).toBe('第 2 单元：进阶');
    expect(target?.context.data).toMatchObject({
      unit: { number: 2, id: 'u2', title: '进阶', materials: [{ url: 'https://a' }] },
      unitPage: 'AI/Agent 学习/02 进阶/02 进阶.md',
      sheetPage: 'AI/Agent 学习/02 进阶/02 进阶 笔记.md',
      deliverable: 'notes',
      questions: { prompts: [{ id: 'p1' }] },
      answers: { p1: '我的回答' },
      lastGrade: null,
      submitAs: 'notes-prompts',
    });
  });

  it('作答页上默认批改；说了批改的在单元页上也批改', async () => {
    const sheet = await resolveAssessmentTarget('/lib', ['AI/Agent 学习/02 进阶/02 进阶 笔记.md'], '');
    expect(sheet?.binding).toMatchObject({ key: 'grade-u2', kind: 'grade' });
    const unit = await resolveAssessmentTarget('/lib', ['AI/Agent 学习/02 进阶/02 进阶.md'], '帮我批改一下');
    expect(unit?.binding).toMatchObject({ key: 'grade-u2', kind: 'grade' });
  });

  it('前面的页面不在计划里就看下一个；老数据 unit.page 也认；没选交付方式出选择题', async () => {
    const target = await resolveAssessmentTarget('/lib', ['AI/随便.md', 'AI/Agent 学习/01 基础/01 基础.md'], '');
    expect(target?.binding).toEqual({ topic: 'AI', data: 'progress-agent', key: 'quiz-u1', kind: 'quiz' });
  });

  it('老结构（没有登记表）读 plan / progress', async () => {
    data.files.clear();
    data.files.set('AI/plan', plan);
    const target = await resolveAssessmentTarget('/lib', ['AI/01 基础/01 基础.md'], '');
    expect(target?.binding).toEqual({ topic: 'AI', data: 'progress', key: 'quiz-u1', kind: 'quiz' });
  });

  it('不在任何单元页、计划读不到或坏了：null', async () => {
    expect(await resolveAssessmentTarget('/lib', ['AI/Agent 学习/学习指南.md'], '')).toBeNull();
    expect(await resolveAssessmentTarget('/lib', ['根目录页.md'], '')).toBeNull();
    data.files.set('AI/plan-agent', 'broken');
    expect(await resolveAssessmentTarget('/lib', ['AI/Agent 学习/02 进阶/02 进阶.md'], '')).toBeNull();
  });

  it('同一主题的登记表只读一次', async () => {
    await resolveAssessmentTarget('/lib', ['AI/a.md', 'AI/b.md'], '');
    expect(data.reads.filter(r => r === 'AI/plans')).toHaveLength(1);
  });
});

describe('assessmentKind / sameBinding / findAssessmentTarget', () => {
  it('作答页上说出题就出题', () => {
    expect(assessmentKind('再出 3 道题', 'sheet', { kind: 'quiz' })).toBe('quiz');
    expect(assessmentKind('', 'unit', null)).toBe('quiz');
    expect(assessmentKind('grade my answers', 'unit', null)).toBe('grade');
  });

  it('同一个结果去处才算同一个', () => {
    const a = { topic: 'AI', data: 'progress', key: 'grade-u1', kind: 'grade' as const };
    expect(sameBinding(a, { ...a })).toBe(true);
    expect(sameBinding(a, { ...a, key: 'quiz-u1', kind: 'quiz' })).toBe(false);
    expect(sameBinding(null, a)).toBe(false);
  });

  it('按 app 眼下看得见的页面找', async () => {
    expect((await findAssessmentTarget('批改'))?.binding).toMatchObject({ key: 'grade-u2' });
  });
});
