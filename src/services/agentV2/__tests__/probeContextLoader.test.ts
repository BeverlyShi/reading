/**
 * probeContextLoader.test.ts — 挂起决策 → ProbeContext 的还原（BEV-362 评审修正）
 * 重点：选项的 label / targetRefs 必须回到模型手里，否则重探测拼不出合法 ScopeTarget。
 */
import { describe, it, expect } from 'vitest';
import { toContextDecision, resolvedDecisionFor, loadProbeContext } from '../context';
import { InMemoryAgentRepository, frozenTask } from '../testing';
import {
  AGENT_V2_SCHEMA_VERSION,
  SUMMARY_SCHEMA_VERSION,
  bookRef,
  messageRef,
  type PendingDecision,
} from '../protocol';

const ISO = '2026-07-24T00:00:00.000Z';

function pending(over: Partial<PendingDecision> = {}): PendingDecision {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    id: 'd1', taskId: 'task-1', taskRef: 'task-1', kind: 'clarify',
    question: '《活着》指哪一本？',
    options: [
      { id: 'book:42', label: '余华《活着》', targetRefs: ['book:42'] },
      { id: 'book:77', label: '另一本《活着》', targetRefs: ['book:77'] },
    ],
    sourceOperationId: 'op', nextProbeAttempt: 1, createdAt: ISO,
    ...over,
  };
}

describe('toContextDecision', () => {
  it('按 optionId 还原出 label 与 targetRefs', () => {
    const d = toContextDecision(pending({ resolution: { optionId: 'book:42' }, resolvedAt: ISO }));
    expect(d.selectedOption).toEqual({
      id: 'book:42', label: '余华《活着》', targetRefs: ['book:42'],
    });
    expect(d.originalQuestion).toBe('《活着》指哪一本？');
  });

  it('freeText 与 optionId 并存时两者都保留（不再被 ?? 吞掉其一）', () => {
    const d = toContextDecision(pending({
      resolution: { optionId: 'book:42', freeText: '就是那本讲福贵的' }, resolvedAt: ISO,
    }));
    expect(d.freeText).toBe('就是那本讲福贵的');
    expect(d.selectedOption?.id).toBe('book:42');
  });

  it('空 freeText 归一为 undefined，不产生"存在但为空"的决议', () => {
    const d = toContextDecision(pending({
      resolution: { optionId: 'book:42', freeText: '   ' }, resolvedAt: ISO,
    }));
    expect(d.freeText).toBeUndefined();
    expect(d.selectedOption?.id).toBe('book:42'); // 选择本身不丢
  });

  it('选项已不在列表中时至少保留 id，不静默丢掉用户选择', () => {
    const d = toContextDecision(pending({ resolution: { optionId: 'gone' }, resolvedAt: ISO }));
    expect(d.selectedOption).toEqual({ id: 'gone', label: 'gone' });
  });

  it('纯自由文本作答时无 selectedOption', () => {
    const d = toContextDecision(pending({ resolution: { freeText: '第二本' }, resolvedAt: ISO }));
    expect(d.selectedOption).toBeUndefined();
    expect(d.freeText).toBe('第二本');
  });
});

describe('resolvedDecisionFor', () => {
  it('仅在决策正是驱动本轮重探时才带上', () => {
    const p = pending({ resolvedAt: ISO, nextProbeAttempt: 1 });
    expect(resolvedDecisionFor(p, 1)).toBe(p);
    expect(resolvedDecisionFor(p, 0)).toBeUndefined();
  });
  it('未解决的决策不带上', () => {
    expect(resolvedDecisionFor(pending(), 1)).toBeUndefined();
  });
  it('无挂起决策时为 undefined', () => {
    expect(resolvedDecisionFor(null, 0)).toBeUndefined();
  });
});

describe('loadProbeContext', () => {
  it('从仓库取记忆并组装终态上下文', async () => {
    const repo = new InMemoryAgentRepository();
    repo.seedRecentTurns('conversation-1', [
      { messageId: 'm1', role: 'user', content: '第一句', createdAt: ISO },
    ]);
    const ctx = await loadProbeContext(repo, frozenTask());
    expect(ctx.memory.recentTurns.map(t => t.messageId)).toEqual(['m1']);
    expect(ctx.task.userMessage).toBe('test question');
  });

  it('recentTurns 含本轮 userMessageId 那条时被过滤（问题3：避免与 task 块的当前问题重复注入）', async () => {
    const repo = new InMemoryAgentRepository();
    repo.seedRecentTurns('conversation-1', [
      { messageId: 'm1', role: 'user', content: '上一轮的问题', createdAt: ISO },
      { messageId: 'm2', role: 'assistant', content: '上一轮的回答', createdAt: ISO },
      { messageId: 'this-turn', role: 'user', content: 'test question', createdAt: ISO },
    ]);
    const task = frozenTask();
    task.request.userMessageId = 'this-turn';
    const ctx = await loadProbeContext(repo, task);
    expect(ctx.memory.recentTurns.map(t => t.messageId)).toEqual(['m1', 'm2']);
  });

  it('userMessageId 缺省（旧任务恢复）时不过滤', async () => {
    const repo = new InMemoryAgentRepository();
    repo.seedRecentTurns('conversation-1', [
      { messageId: 'm1', role: 'user', content: '第一句', createdAt: ISO },
    ]);
    const ctx = await loadProbeContext(repo, frozenTask());
    expect(ctx.memory.recentTurns.map(t => t.messageId)).toEqual(['m1']);
  });

  it('带上已解决决策时，label 出现在上下文中', async () => {
    const repo = new InMemoryAgentRepository();
    const ctx = await loadProbeContext(
      repo, frozenTask(), pending({ resolution: { optionId: 'book:42' }, resolvedAt: ISO }),
    );
    expect(ctx.task.pendingDecision?.selectedOption?.label).toBe('余华《活着》');
  });

  // ── BEV-361 ───────────────────────────────────────────────────────────────

  it('焦点取自冻结的 request（重放必须得到同一份输入）', async () => {
    const repo = new InMemoryAgentRepository();
    const task = frozenTask();
    task.request.focus = { currentBook: { ref: bookRef('b-1'), label: '《活着》' } };
    const ctx = await loadProbeContext(repo, task);
    expect(ctx.focus.currentBook?.ref).toBe(bookRef('b-1'));
  });

  it('本轮命中远距离指代时召回原始片段', async () => {
    const repo = new InMemoryAgentRepository();
    const task = frozenTask();
    task.request.userMessage = '展开说说第二个观点';
    repo.seedRecentTurns('conversation-1', [
      { messageId: 'm-2', role: 'assistant', content: '规模扩张会降低成本', createdAt: ISO },
    ]);
    repo.seedRollingSummary({
      conversationId: 'conversation-1', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: 'v', status: 'current', coveredThroughMessageId: 'm-2', sourceHash: 'h',
      state: {
        userProvidedContext: [], constraints: [], decisions: [], priorAnswers: [],
        openThreads: [], corrections: [],
        referents: [{
          expression: '第二个观点', targetRef: messageRef('m-2'),
          label: '规模扩张会降低成本', lastMentionMessageId: 'm-2',
        }],
      },
    });
    const ctx = await loadProbeContext(repo, task);
    expect(ctx.memory.recalledTurns).toEqual([
      { ref: messageRef('m-2'), role: 'assistant', excerpt: '规模扩张会降低成本' },
    ]);
  });

  it('restricted 选「允许本次检索」→ 本任务带 retrievalGrant', async () => {
    const repo = new InMemoryAgentRepository();
    const ctx = await loadProbeContext(repo, frozenTask(), pending({
      kind: 'restricted',
      resolution: { optionId: 'allow_once' },
      resolvedAt: ISO,
    }));
    expect(ctx.task.retrievalGrant).toBe('allow_once');
  });

  it('选「保持不检索」不构成授权', async () => {
    const repo = new InMemoryAgentRepository();
    const ctx = await loadProbeContext(repo, frozenTask(), pending({
      kind: 'restricted',
      resolution: { optionId: 'keep_restricted' },
      resolvedAt: ISO,
    }));
    expect(ctx.task.retrievalGrant).toBeUndefined();
  });

  // ── BEV-380：焦点书目 ref → 正文语言批量查询 ──────────────────────────────

  it('从焦点 currentBook/mentionedResources 收集 bookId，批量查语言并挂进上下文', async () => {
    const repo = new InMemoryAgentRepository();
    repo.seedBookLanguage('b-1', 'en');
    repo.seedBookLanguage('b-2', 'zh');
    const task = frozenTask();
    task.request.focus = {
      currentBook: { ref: bookRef('b-1'), label: '《The Window Has Closed》' },
      mentionedResources: [{ ref: bookRef('b-2'), label: '《活着》' }],
    };
    const ctx = await loadProbeContext(repo, task);
    expect(ctx.bookLanguages).toEqual({ 'b-1': 'en', 'b-2': 'zh' });
  });

  it('无焦点书目 ref 时不查语言，上下文不带 bookLanguages 键', async () => {
    const repo = new InMemoryAgentRepository();
    const ctx = await loadProbeContext(repo, frozenTask());
    expect(ctx.bookLanguages).toBeUndefined();
  });

  it('未回填/判不准的书没有对应键（不是显式 null）', async () => {
    const repo = new InMemoryAgentRepository();
    // 不 seed b-1 的语言
    const task = frozenTask();
    task.request.focus = { currentBook: { ref: bookRef('b-1'), label: '《活着》' } };
    const ctx = await loadProbeContext(repo, task);
    expect(ctx.bookLanguages).toBeUndefined();
  });
});
