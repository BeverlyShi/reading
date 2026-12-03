import { describe, expect, it } from 'vitest';

import { buildTaskPrompt, finalAssistant, taskErrorText } from '../taskPrompt.js';

describe('buildTaskPrompt：固定说明 + 任务 + 输入', () => {
  it('带主题目录、只读说明、用 submit_result 交回；输入放进 json 代码块', () => {
    const text = buildTaskPrompt({ task: '  出 3 道题  ', input: { goal: '第一周' }, topic: 'AI 自学' });
    expect(text).toContain('`AI 自学/`');
    expect(text).toContain('只读任务');
    expect(text).toContain('submit_result');
    expect(text).not.toContain('```json 代码块');
    expect(text).toContain('## 任务\n\n出 3 道题\n');
    expect(text).toContain('```json\n{\n  "goal": "第一周"\n}\n```');
  });

  it('不在主题里、没有输入', () => {
    const text = buildTaskPrompt({ task: 'x', topic: null });
    expect(text).toContain('不在任何主题里');
    expect(text).toContain('（没有）');
  });

  it('输入里带反引号：代码块围栏加长，不会被截断', () => {
    const text = buildTaskPrompt({ task: 'x', input: { code: '```js\n1\n```' }, topic: 'T' });
    expect(text).toContain('````json\n');
    expect(text.trimEnd().endsWith('````')).toBe(true);
  });

  it('英文界面出英文说明', () => {
    const text = buildTaskPrompt({ task: 'grade it', input: [1, 2], topic: 'T' }, 'en');
    expect(text).toContain('read-only task');
    expect(text).toContain('## Task\n\ngrade it');
    expect(text).not.toMatch(/[一-鿿]/);
  });
});

describe('buildTaskPrompt：点名技能', () => {
  it('技能正文与目录放在任务前面的技能段里', () => {
    const skill = { name: 'unit-assessment', body: '## 出题\n\n每题带出处', dir: '/s/unit-assessment' };
    const zh = buildTaskPrompt({ task: '出 3 道题', input: null, topic: 'AI' }, 'zh', skill);
    expect(zh).toContain('## 技能：unit-assessment');
    expect(zh).toContain('每题带出处');
    expect(zh).toContain('`/s/unit-assessment`');
    expect(zh.indexOf('每题带出处')).toBeLessThan(zh.lastIndexOf('出 3 道题'));
    expect(buildTaskPrompt({ task: 'x', input: null, topic: 'AI' }, 'en', skill)).toContain('## Skill: unit-assessment');
    expect(buildTaskPrompt({ task: 'x', input: null, topic: 'AI' }, 'zh')).not.toContain('技能：');
  });
});

describe('taskErrorText', () => {
  it('没交回结果有中英两种说法', () => {
    expect(taskErrorText('noResult')).toBe('助手没有交回结果');
    expect(taskErrorText('noResult', 'en')).not.toMatch(/[一-鿿]/);
  });
});

describe('finalAssistant：最后一条助手消息', () => {
  it('只拼正文，跳过思考与工具调用；带出错误与中止', () => {
    const messages = [
      { role: 'user', content: 'x' },
      { role: 'assistant', content: [{ type: 'text', text: 'old' }] },
      { role: 'toolResult', content: [] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: '想' }, { type: 'text', text: '```json\n' }, { type: 'text', text: '1\n```' }] },
    ];
    expect(finalAssistant(messages)).toEqual({ text: '```json\n1\n```' });
    expect(finalAssistant([{ role: 'assistant', content: [], stopReason: 'error', errorMessage: '额度用完了' }]))
      .toEqual({ text: '', error: '额度用完了' });
    expect(finalAssistant([{ role: 'assistant', content: [], stopReason: 'aborted' }])).toEqual({ text: '', aborted: true });
    expect(finalAssistant([{ role: 'user', content: 'x' }])).toBeNull();
  });
});
