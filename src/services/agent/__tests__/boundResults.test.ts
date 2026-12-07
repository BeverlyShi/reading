// @vitest-environment node
/**
 * boundResults.test.ts — 对话里交回的结果：按绑定再校验、走主题数据的串行队列合并写、改判覆盖、不合格不写（学习计划改版批 1）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResultBinding } from '@reading/core/assessment';

const disk = vi.hoisted(() => ({ files: new Map<string, string>() }));

vi.mock('@/services/env', () => ({ isDesktop: () => false }));
vi.mock('@/services/wiki/wikiService', () => ({
  statPaths: async (_root: string, rels: string[]) => rels.map(rel => ({ rel, kind: disk.files.has(rel) ? 'file' : null, size: null, mtimeMs: null })),
  readFile: async (_root: string, rel: string) => {
    // 让读盘慢一拍，并发写时才能看出有没有排队
    await new Promise(resolve => setTimeout(resolve, 1));
    const text = disk.files.get(rel);
    if (text === undefined) throw new Error(`读取 ${rel} 失败`);
    return text;
  },
  ensureDir: async () => {},
  writeFile: async (_root: string, rel: string, content: string) => { disk.files.set(rel, content); },
}));

const { writeBoundResult, bindingWritable } = await import('../boundResults');
const { __resetTopicData, updateTopicData, writeTopicData } = await import('@/services/wiki/topicData');

const REL = 'AI/.data/progress-p1.json';
const stored = () => JSON.parse(disk.files.get(REL) ?? 'null') as Record<string, Record<string, unknown>> | null;
const binding: ResultBinding = { topic: 'AI', data: 'progress-p1', key: 'grade-u1', kind: 'grade' };
const grade = (verdict: 'pass' | 'revise') => ({ verdict, summary: verdict === 'pass' ? '通过' : '再改改', comments: [{ ref: 'q1', text: '意见' }] });

beforeEach(() => {
  __resetTopicData();
  disk.files.clear();
});

describe('writeBoundResult', () => {
  it('合进已有数据：保留槽位原有字段、去掉 error，记会话与完成时间', async () => {
    await writeTopicData('/r', 'AI', 'progress-p1', { 'answers-u1': { q1: 'x' }, 'grade-u1': { status: 'running', startedAt: 1, error: '旧的' } });
    expect(await writeBoundResult('/r', binding, grade('revise'), '/s/1.jsonl')).toBe(true);
    expect(stored()).toEqual({
      'answers-u1': { q1: 'x' },
      'grade-u1': { status: 'done', startedAt: 1, result: grade('revise'), session: '/s/1.jsonl', finishedAt: expect.any(Number) },
    });
  });

  it('改判：再交一次覆盖成最后一次', async () => {
    await writeBoundResult('/r', binding, grade('revise'), '/s/1.jsonl');
    await writeBoundResult('/r', binding, grade('pass'), '/s/1.jsonl');
    expect(stored()?.['grade-u1']).toMatchObject({ status: 'done', result: grade('pass') });
  });

  it('和模块同时写不丢数据（同一个串行队列，先读盘再合并）', async () => {
    await writeTopicData('/r', 'AI', 'progress-p1', {});
    await Promise.all([
      writeBoundResult('/r', binding, grade('pass'), null),
      updateTopicData('/r', 'AI', 'progress-p1', cur => ({ ...cur, 'answers-u2': { q1: 1 } })),
      writeBoundResult('/r', { ...binding, key: 'quiz-u2', kind: 'quiz' }, { questions: [{ id: 'q1', type: 'short', q: 'x' }] }),
    ]);
    expect(Object.keys(stored() ?? {}).sort()).toEqual(['answers-u2', 'grade-u1', 'quiz-u2']);
    expect(stored()?.['grade-u1']).not.toHaveProperty('session');
  });

  it('格式不对、位置不合法：不写，返回 false', async () => {
    expect(await writeBoundResult('/r', binding, { verdict: 'maybe' })).toBe(false);
    expect(await writeBoundResult('/r', { ...binding, data: 'Bad Name' }, grade('pass'))).toBe(false);
    expect(await writeBoundResult('/r', { ...binding, topic: '' }, grade('pass'))).toBe(false);
    expect(disk.files.size).toBe(0);
  });

  it('bindingWritable', () => {
    expect(bindingWritable(binding)).toBe(true);
    expect(bindingWritable({ ...binding, key: ' ' })).toBe(false);
    expect(bindingWritable({ ...binding, key: '__proto__' })).toBe(false);
  });
});
