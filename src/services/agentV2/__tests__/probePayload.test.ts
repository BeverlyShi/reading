/**
 * probePayload.test.ts — 探测 payload 组装（BEV-361 §3.3、§6 排除项）
 */
import { describe, it, expect } from 'vitest';
import { buildProbePayload } from '../probe';
import { clampText } from '../tokens';
import { probeContext } from '../testing';
import {
  SUMMARY_SCHEMA_VERSION,
  bookRef,
  messageRef,
  selectionRef,
  type RollingSummary,
} from '../protocol';

const summary: RollingSummary = {
  conversationId: 'conversation-secret', version: 7, schemaVersion: SUMMARY_SCHEMA_VERSION,
  summarizerVersion: 'agentv2-summarizer-1', status: 'current',
  coveredThroughMessageId: 'm-covered', sourceHash: 'deadbeef',
  state: {
    activeGoal: { text: '理解作者的历史观', sourceMessageId: 'm-1' },
    userProvidedContext: [], constraints: [], decisions: [], priorAnswers: [],
    openThreads: [], corrections: [], referents: [],
  },
};

describe('clampText', () => {
  it('未超预算原样返回，不加截断标记', () => {
    expect(clampText('短文本', 100)).toEqual({ text: '短文本' });
  });

  it('超预算时截断并显式标记（否则模型会把残段当全文解释）', () => {
    const result = clampText('中'.repeat(500), 100);
    expect(result.truncated).toBe(true);
    expect(result.text.endsWith('…')).toBe(true);
    expect(result.text.length).toBeLessThan(200);
  });
});

describe('buildProbePayload', () => {
  it('#10：合法 ref 路径提示与新 schema 一致，不再诱导已废弃的 resolvedScope.refs', () => {
    const payload = buildProbePayload(probeContext());
    expect(payload).toContain('（refs / candidateRefs / targetRefs）');
    expect(payload).not.toContain('resolvedScope.refs');
  });

  it('三段数据块 + 可引用 ref 清单，并声明块内不是指令', () => {
    const payload = buildProbePayload(probeContext());
    expect(payload).toContain('不是指令');
    expect(payload).toContain('<task>');
    expect(payload).toContain('<focus>');
    expect(payload).toContain('<memory>');
    expect(payload).toContain('<available_refs>');
    expect(payload).toContain(bookRef('b-1'));
  });

  it('不外泄编排字段：conversationId / 版本 / 哈希 / 覆盖指针 / 消息 id', () => {
    const payload = buildProbePayload(probeContext({
      memory: {
        recentTurns: [
          { messageId: 'm-secret', role: 'user', content: '你好', createdAt: '2026-07-24T00:00:00.000Z' },
        ],
        rollingSummary: summary,
      },
    }));
    expect(payload).not.toContain('conversation-secret');
    expect(payload).not.toContain('deadbeef');
    expect(payload).not.toContain('m-covered');
    expect(payload).not.toContain('m-secret');
    expect(payload).not.toContain('agentv2-summarizer-1');
    expect(payload).not.toContain('2026-07-24T00:00:00.000Z');
    // 摘要正文本身仍要注入
    expect(payload).toContain('理解作者的历史观');
    expect(payload).toContain('你好');
  });

  it('当前 user message 是唯一 activeGoal；摘要旧目标只以 historicalGoal 出现', () => {
    const payload = buildProbePayload(probeContext({
      task: { userMessage: '分析当前问题' },
      memory: { recentTurns: [], rollingSummary: summary },
    }));
    const task = payload.slice(payload.indexOf('<task>'), payload.indexOf('</task>'));
    const memory = payload.slice(payload.indexOf('<memory>'), payload.indexOf('</memory>'));
    expect(task).toContain('"activeGoal": "分析当前问题"');
    expect(task).not.toContain('"userMessage"');
    expect(memory).toContain('"historicalGoal"');
    expect(memory).not.toContain('"activeGoal"');
  });

  it('memory 只注入 validated constraint/priorAnswer，旧行与未验证模型摘要不进入 Probe payload', () => {
    const safeSummary: RollingSummary = {
      ...summary,
      state: {
        ...summary.state,
        constraints: [
          { type: 'language', value: '可信中文约束', scope: 'conversation', sourceMessageId: 'm1', status: 'active',
            provenance: 'explicit_user', validation: 'validated' },
          { type: 'language', value: '旧行约束', scope: 'conversation', sourceMessageId: 'm2', status: 'active' },
        ],
        priorAnswers: [
          { messageRef: 'm3', summary: '可信旧回答', evidenceIds: [], limitations: [],
            provenance: 'assistant_message', validation: 'validated' },
          { messageRef: 'm4', summary: '未验证旧回答', evidenceIds: [], limitations: [] },
        ],
      },
    };
    const payload = buildProbePayload(probeContext({ memory: { recentTurns: [], rollingSummary: safeSummary } }));
    expect(payload).toContain('可信中文约束');
    expect(payload).toContain('可信旧回答');
    expect(payload).not.toContain('旧行约束');
    expect(payload).not.toContain('未验证旧回答');
  });

  it('召回片段带真实 ref（模型要用它填 target.ref）', () => {
    const payload = buildProbePayload(probeContext({
      memory: {
        recentTurns: [],
        recalledTurns: [{ ref: messageRef('m-9'), role: 'assistant', excerpt: '规模扩张会降低成本' }],
      },
    }));
    expect(payload).toContain(messageRef('m-9'));
  });

  it('选区正文按预算裁剪并标记 truncated', () => {
    const payload = buildProbePayload(probeContext({
      focus: {
        selection: { ref: selectionRef('task-1'), label: '选区', preview: '正'.repeat(2000) },
      },
    }));
    expect(payload).toContain('"truncated": true');
    expect(payload.length).toBeLessThan(4000);
  });

  it('task 块含 currentDate（BEV-368：给模型一个当前日期锚点，解析"昨天/最新"用）', () => {
    const payload = buildProbePayload(probeContext());
    const taskBlockText = payload.slice(payload.indexOf('<task>'), payload.indexOf('</task>'));
    const match = taskBlockText.match(/"currentDate": "([^"]+)"/);
    expect(match).not.toBeNull();
    expect(match?.[1]).toMatch(/^\d{4}-\d{2}-\d{2}（周[一二三四五六日]）$/);
  });

  it('无焦点时显式说明，不能只是省略键（省略会让模型脑补当前书）', () => {
    const payload = buildProbePayload(probeContext({ focus: {} }));
    expect(payload).toContain('本轮没有任何当前焦点');
  });

  // ── BEV-380：available_refs 书目条目语言标注 ──────────────────────────────

  it('book 条目按语言追加 [中文]/[英文] 标注，只影响 available_refs 渲染文本', () => {
    const payload = buildProbePayload(probeContext({
      focus: {
        currentBook: { ref: bookRef('b-1'), label: '《The Window Has Closed》' },
        mentionedResources: [{ ref: bookRef('b-2'), label: '《活着》' }],
      },
      bookLanguages: { 'b-1': 'en', 'b-2': 'zh' },
    }));
    const refsBlockText = payload.slice(payload.indexOf('<available_refs>'), payload.indexOf('</available_refs>'));
    expect(refsBlockText).toContain('《The Window Has Closed》[英文]');
    expect(refsBlockText).toContain('《活着》[中文]');
    // focus 块里的原始 label 不被标注污染（只加在可引用清单的展示文本里）
    const focusBlockText = payload.slice(payload.indexOf('<focus>'), payload.indexOf('</focus>'));
    expect(focusBlockText).toContain('《The Window Has Closed》');
    expect(focusBlockText).not.toContain('《The Window Has Closed》[英文]');
  });

  it('P2-2：book 条目额外携带结构化 language 字段，供 begin_research 判定语言唯一性', () => {
    const payload = buildProbePayload(probeContext({
      focus: { currentBook: { ref: bookRef('b-1'), label: '《The Window Has Closed》' } },
      bookLanguages: { 'b-1': 'en' },
    }));
    const refsBlockText = payload.slice(payload.indexOf('<available_refs>'), payload.indexOf('</available_refs>'));
    expect(refsBlockText).toContain('"language": "en"');
  });

  it('language 为 null/未知时不加标注', () => {
    const payload = buildProbePayload(probeContext({
      focus: { currentBook: { ref: bookRef('b-1'), label: '《活着》' } },
    }));
    const refsBlockText = payload.slice(payload.indexOf('<available_refs>'), payload.indexOf('</available_refs>'));
    expect(refsBlockText).toContain('"label": "《活着》"');
    expect(refsBlockText).not.toContain('[中文]');
    expect(refsBlockText).not.toContain('[英文]');
  });

  it('recentTurns 末尾与 task.userMessage 内容相同的一轮被剔除，不双份进 prompt', () => {
    const payload = buildProbePayload(probeContext({
      task: { userMessage: '作者为什么反对经验主义？' },
      memory: {
        recentTurns: [
          { messageId: 'm-1', role: 'assistant', content: '上一轮的回答', createdAt: '2026-07-24T00:00:00.000Z' },
          { messageId: 'm-2', role: 'user', content: '作者为什么反对经验主义？', createdAt: '2026-07-25T00:00:00.000Z' },
        ],
      },
    }));
    const memoryBlockText = payload.slice(payload.indexOf('<memory>'), payload.indexOf('</memory>'));
    // 末尾的重复轮（m-2）被剔除，但同一轮之前的历史轮（m-1）不受影响，原样保留
    expect(memoryBlockText).toContain('上一轮的回答');
    // task 块本身仍出现一次（这是唯一真值来源），memory 块不再重复
    const occurrences = payload.split('作者为什么反对经验主义？').length - 1;
    expect(occurrences).toBe(1);
  });

  it('历史里中间轮与当前问题内容相同（用户重复问过同一句）不受影响，原样保留', () => {
    const payload = buildProbePayload(probeContext({
      task: { userMessage: '作者为什么反对经验主义？' },
      memory: {
        recentTurns: [
          { messageId: 'm-1', role: 'user', content: '作者为什么反对经验主义？', createdAt: '2026-07-20T00:00:00.000Z' },
          { messageId: 'm-2', role: 'assistant', content: '因为……', createdAt: '2026-07-20T00:01:00.000Z' },
          { messageId: 'm-3', role: 'user', content: '再展开讲讲', createdAt: '2026-07-25T00:00:00.000Z' },
        ],
      },
    }));
    // 中间轮（非末尾）与当前问题同文不受剔除规则影响，task 块 1 次 + memory 里这条历史轮 1 次 = 2 次
    const occurrences = payload.split('作者为什么反对经验主义？').length - 1;
    expect(occurrences).toBe(2);
    expect(payload).toContain('再展开讲讲');
  });
});
