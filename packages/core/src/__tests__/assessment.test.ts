import { describe, expect, it } from 'vitest';

import {
  isResultBinding,
  QUIZ_MAX_QUESTIONS,
  RESULT_KINDS,
  RESULT_MAX_BYTES,
  RESULT_SCHEMAS,
  resultFromParams,
  validateResult,
} from '../assessment.js';

const choice = { id: 'q1', type: 'choice', q: '上下文窗口是什么？', options: ['A', 'B', 'C'], answer: 1, explain: '因为…', source: '第 2 节' };
const short = { id: 'q2', type: 'short', q: '用自己的话说说', source: '' };

describe('validateResult：quiz', () => {
  it('合格：去掉多余字段、修剪文字、空出处当没写', () => {
    const r = validateResult('quiz', { questions: [{ ...choice, q: '  上下文窗口是什么？ ', extra: 1 }, short], note: 'x' });
    expect(r).toEqual({ ok: true, value: { questions: [choice, { id: 'q2', type: 'short', q: '用自己的话说说' }] } });
  });

  it('逐条报错：题型、答案越界、缺解析、选项太少、题号重复、题目为空', () => {
    const r = validateResult('quiz', {
      questions: [
        { ...choice, answer: 3 },
        { ...choice, id: 'q1', explain: '' },
        { id: 'q3', type: 'choice', q: 'x', options: ['只有一个'], answer: 0, explain: 'e' },
        { id: 'q4', type: 'essay', q: 'x' },
        { id: 'q5', type: 'short', q: '  ' },
      ],
    });
    expect(r.ok).toBe(false);
    const errors = !r.ok ? r.errors.join('\n') : '';
    expect(errors).toContain('questions[0].answer');
    expect(errors).toContain('questions[1].explain');
    expect(errors).toContain('「q1」重复');
    expect(errors).toContain('questions[2].options');
    expect(errors).toContain('questions[3].type');
    expect(errors).toContain('questions[4].q');
  });

  it('题数在 1–上限之间；不是对象直接报错', () => {
    expect(validateResult('quiz', { questions: [] }).ok).toBe(false);
    const many = Array.from({ length: QUIZ_MAX_QUESTIONS + 1 }, (_, i) => ({ id: `q${i}`, type: 'short', q: 'x' }));
    expect(validateResult('quiz', { questions: many }).ok).toBe(false);
    expect(validateResult('quiz', [1]).ok).toBe(false);
    expect(validateResult('quiz', null).ok).toBe(false);
  });

  it('英文错误说明', () => {
    const r = validateResult('quiz', { questions: [{ id: 'q1', type: 'short', q: '' }] }, 'en');
    expect(!r.ok && r.errors[0]).toBe('questions[0].q should be non-empty text');
  });
});

describe('validateResult：notes-prompts', () => {
  it('合格；hint、source 可选', () => {
    const r = validateResult('notes-prompts', { prompts: [{ id: 'p1', q: '为什么', hint: '从两方面写' }, { id: 'p2', q: '怎么做' }] });
    expect(r).toEqual({ ok: true, value: { prompts: [{ id: 'p1', q: '为什么', hint: '从两方面写' }, { id: 'p2', q: '怎么做' }] } });
  });

  it('题号重复、hint 不是文字', () => {
    const r = validateResult('notes-prompts', { prompts: [{ id: 'p1', q: 'a' }, { id: 'p1', q: 'b', hint: 3 }] });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.join('\n')).toMatch(/重复[\s\S]*hint|hint[\s\S]*重复/);
  });
});

describe('validateResult：grade', () => {
  it('合格；意见可以不带题号，可以没有意见', () => {
    expect(validateResult('grade', { verdict: 'revise', summary: '第 2 题再看看', comments: [{ ref: 'q2', text: '缺例子' }, { text: '整体不错' }] }))
      .toEqual({ ok: true, value: { verdict: 'revise', summary: '第 2 题再看看', comments: [{ ref: 'q2', text: '缺例子' }, { text: '整体不错' }] } });
    expect(validateResult('grade', { verdict: 'pass', summary: '好', comments: [] }).ok).toBe(true);
  });

  it('结论只能 pass / revise，summary 不能空，comments 要是数组', () => {
    const r = validateResult('grade', { verdict: 'ok', summary: '', comments: 'x' });
    expect(!r.ok && r.errors).toHaveLength(3);
  });
});

describe('validateResult：json 与大小', () => {
  it('json 只要是 JSON 值', () => {
    expect(validateResult('json', [1, 'a'])).toEqual({ ok: true, value: [1, 'a'] });
    expect(validateResult('json', null)).toEqual({ ok: true, value: null });
    expect(validateResult('json', undefined).ok).toBe(false);
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(validateResult('json', loop).ok).toBe(false);
  });

  it('超过上限一律不收', () => {
    const big = { prompts: [{ id: 'p1', q: 'x'.repeat(RESULT_MAX_BYTES) }] };
    const r = validateResult('notes-prompts', big);
    expect(!r.ok && r.errors[0]).toContain('太大');
  });
});

describe('schema 与参数', () => {
  it('每种结果都有 schema（工具参数），json 包一层 result', () => {
    for (const kind of RESULT_KINDS) expect(RESULT_SCHEMAS[kind].type).toBe('object');
    expect(resultFromParams('json', { result: { a: 1 } })).toEqual({ a: 1 });
    expect(resultFromParams('json', 'x')).toBeUndefined();
    expect(resultFromParams('grade', { verdict: 'pass' })).toEqual({ verdict: 'pass' });
  });

  it('isResultBinding', () => {
    expect(isResultBinding({ topic: 'T', data: 'progress-a', key: 'quiz-u1', kind: 'quiz' })).toBe(true);
    expect(isResultBinding({ topic: 'T', data: 'progress-a', key: 'quiz-u1', kind: 'essay' })).toBe(false);
    expect(isResultBinding({ topic: 'T', data: 'progress-a' })).toBe(false);
    expect(isResultBinding(null)).toBe(false);
  });
});
