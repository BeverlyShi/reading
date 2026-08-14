/**
 * contextManifest.test.ts — 片段渲染与记账单（上下文架构方案 §4.4，阶段 1）
 *
 * 这一层的正确性只关乎两件事：片段摊平成 messages 的形状对不对、记账单说的和真发出去的
 * 是不是同一批片段。选哪些片段是 Provider 的事，砍哪些是预算的事，都不在这里。
 */
import { describe, it, expect } from 'vitest';

import { SECTION_PRIORITY } from '../contextBudget';
import { buildManifest, makeSection, renderSections, sectionTokens } from '../contextManifest';
import type { ContextSection } from '../../protocol/contextCompiler';

function systemSection(id: string, text: string): ContextSection {
  return makeSection({
    id,
    provider: 'systemRules',
    priority: SECTION_PRIORITY.systemRules,
    render: { target: 'system', text },
    provenance: { kind: 'static' },
  });
}

function userSection(id: string, content: string, priority: number = SECTION_PRIORITY.recentTurns): ContextSection {
  return makeSection({
    id,
    provider: 'recentTurns',
    priority,
    render: { target: 'message', message: { role: 'user', content } },
    provenance: { kind: 'message', ids: [id] },
  });
}

describe('sectionTokens', () => {
  it('system 片段按纯文本算，独立消息按消息口径算（含 role 开销）', () => {
    const text = '你是一个助理智能体。';
    const asSystem = sectionTokens({ target: 'system', text });
    const asMessage = sectionTokens({ target: 'message', message: { role: 'user', content: text } });
    expect(asSystem).toBeGreaterThan(0);
    expect(asMessage).toBeGreaterThan(asSystem);
  });

  it('正文为空、体积全在 tool_calls 里的 assistant 轮不会被估成 0', () => {
    const tokens = sectionTokens({
      target: 'message',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_1',
          type: 'function',
          function: { name: 'search_book', arguments: '{"query":"福贵的家人先后怎么离世"}' },
        }],
      },
    });
    expect(tokens).toBeGreaterThan(10);
  });

  it('makeSection 自己算 token，调用方不必（也不能）填一个对不上的数', () => {
    const section = userSection('turn:m1', '福贵最后剩下了什么？');
    expect(section.tokens).toBe(sectionTokens(section.render));
  });
});

describe('renderSections', () => {
  it('system 片段合成一条 system 消息，其余按顺序排在其后', () => {
    const { systemPrompt, messages } = renderSections([
      systemSection('system:rules', '规则'),
      userSection('turn:m1', '上一轮问题'),
      userSection('question:current', '本轮问题', SECTION_PRIORITY.currentQuestion),
    ]);
    expect(systemPrompt).toBe('规则');
    expect(messages).toEqual([
      { role: 'system', content: '规则' },
      { role: 'user', content: '上一轮问题' },
      { role: 'user', content: '本轮问题' },
    ]);
  });

  it('多个 system 片段按顺序以空行相接', () => {
    const { systemPrompt } = renderSections([
      systemSection('system:rules', '规则'),
      systemSection('system:runtime', '今天是 2026-08-12'),
    ]);
    expect(systemPrompt).toBe('规则\n\n今天是 2026-08-12');
  });

  it('没有 system 片段时不产一条空的 system 消息', () => {
    const { systemPrompt, messages } = renderSections([userSection('question:current', '问题')]);
    expect(systemPrompt).toBe('');
    expect(messages).toEqual([{ role: 'user', content: '问题' }]);
  });
});

describe('buildManifest', () => {
  it('used 是进 prompt 的片段 token 之和，被排除的不计入', () => {
    const included = [systemSection('system:rules', '规则'), userSection('turn:m1', '甲')];
    const dropped = userSection('turn:m0', '乙');
    const manifest = buildManifest({
      conversationId: 'conv_1',
      budgetLimit: 4000,
      included,
      excluded: [{ section: dropped, status: 'dropped_budget', reason: '预算不足' }],
    });
    expect(manifest.budget).toEqual({
      limit: 4000,
      used: included[0].tokens + included[1].tokens,
    });
  });

  it('被排除的片段必须留在单子里，带 status 与原因（少注入是静默失忆，要能查）', () => {
    const filtered = userSection('summary:goal:g_12', '旧目标', SECTION_PRIORITY.summaryScoped);
    const manifest = buildManifest({
      conversationId: 'conv_1',
      budgetLimit: 0,
      included: [systemSection('system:rules', '规则')],
      excluded: [{ section: filtered, status: 'filtered_scope', reason: 'scope 未命中 topic:A' }],
    });
    expect(manifest.entries).toHaveLength(2);
    expect(manifest.entries[1]).toMatchObject({
      id: 'summary:goal:g_12',
      status: 'filtered_scope',
      reason: 'scope 未命中 topic:A',
      provenance: { kind: 'message', ids: ['summary:goal:g_12'] },
    });
  });

  it('记账单只记元数据，不夹带 prompt 正文', () => {
    const manifest = buildManifest({
      conversationId: 'conv_1',
      budgetLimit: 0,
      included: [userSection('turn:m1', '这句正文不该出现在 Manifest 里')],
    });
    expect(JSON.stringify(manifest)).not.toContain('这句正文不该出现在 Manifest 里');
  });
});
