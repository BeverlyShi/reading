import { describe, expect, it } from 'vitest';

import { buildTaskPrompt, extractTaskJson, finalAssistant, taskErrorText } from '../taskPrompt.js';

describe('buildTaskPrompt：固定说明 + 任务 + 输入', () => {
  it('带主题目录、只读说明、最后只输出 json 代码块；输入放进 json 代码块', () => {
    const text = buildTaskPrompt({ task: '  出 3 道题  ', input: { goal: '第一周' }, topic: 'AI 自学' });
    expect(text).toContain('`AI 自学/`');
    expect(text).toContain('只读任务');
    expect(text).toContain('```json 代码块');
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

describe('extractTaskJson：取最后一个 json 代码块，没有就整段解析', () => {
  it('多个代码块取最后一个', () => {
    const text = '先想一下\n```json\n{"draft":true}\n```\n最终：\n```json\n{"score": 80, "ok": true}\n```';
    expect(extractTaskJson(text)).toEqual({ ok: true, value: { score: 80, ok: true } });
  });

  it('加长的围栏、内容里有三个反引号', () => {
    const text = '````json\n{"code":"```x```"}\n````';
    expect(extractTaskJson(text)).toEqual({ ok: true, value: { code: '```x```' } });
  });

  it('没有代码块：整段试解析（数组、字符串都行）', () => {
    expect(extractTaskJson(' [1, 2] ')).toEqual({ ok: true, value: [1, 2] });
    expect(extractTaskJson('"好"')).toEqual({ ok: true, value: '好' });
  });

  it('解析不了算失败，带出原文开头；空的算没给结果', () => {
    const bad = extractTaskJson('做不了，因为链接打不开');
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toContain('不是 JSON');
    expect(!bad.ok && bad.error).toContain('链接打不开');
    expect(extractTaskJson('```json\n{bad}\n```').ok).toBe(false);
    expect(extractTaskJson('  ')).toEqual({ ok: false, error: taskErrorText('empty') });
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
