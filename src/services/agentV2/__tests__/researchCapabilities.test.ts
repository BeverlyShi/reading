/**
 * researchCapabilities.test.ts — 研究环前置检查（BEV-363 P1）
 *
 * 资源解析与能力闸门：范围里到底有没有能搜的东西、约束要求的来源是否真的可用。
 * 判定必须发生在调模型之前，故全部走纯函数 + 内存桩，不打网络、不碰真实书库。
 */
import { describe, it, expect } from 'vitest';
import { resolveResources, searchableBookIds } from '../research/resourceResolver';
import { resolveCapabilities } from '../research/capabilities';
import type { BookIndexState } from '../../bookAnalysisService';
import {
  bookRef,
  chapterRef,
  selectionRef,
  topicRef,
  type ResourceDescriptor,
  type ScopeTarget,
} from '../protocol';

const BOOKS = [
  { id: 'b1', title: '规模', topicId: 't1' },
  { id: 'b2', title: '复杂', topicId: 't1' },
  { id: 'b3', title: '无关的书', topicId: null },
];

/** 内存书库：语义与真实查询一致——按 id 精确取，查不到就是不存在 */
function deps(states: Record<string, BookIndexState>) {
  return {
    loadBooks: async (ids: string[]) => BOOKS.filter(b => ids.includes(b.id)),
    loadTopicBooks: async (topicId: string) => BOOKS.filter(b => b.topicId === topicId),
    indexStates: async (ids: string[]) => new Map(ids.map(id => [id, states[id] ?? 'none'])),
  };
}

function target(ref: string, label: string, type: ScopeTarget['type'] = 'named_book'): ScopeTarget {
  return { type, ref, label };
}

describe('resolveResources', () => {
  it('书 ref → 可用资源，标签以书库为准', async () => {
    const resources = await resolveResources(
      { targets: [target(bookRef('b1'), '模型给的旧标题')] },
      deps({ b1: 'ready' }),
    );
    expect(resources).toEqual<ResourceDescriptor[]>([
      { ref: bookRef('b1'), label: '规模', kind: 'book', availability: 'available' },
    ]);
  });

  it('索引态映射：indexing/none → unindexed，no_key → unavailable', async () => {
    const targets = [target(bookRef('b1'), 'A'), target(bookRef('b2'), 'B'), target(bookRef('b3'), 'C')];
    const resources = await resolveResources(
      { targets },
      deps({ b1: 'indexing', b2: 'none', b3: 'no_key' }),
    );
    expect(resources.map(r => r.availability)).toEqual(['unindexed', 'unindexed', 'unavailable']);
  });

  it('主题 ref 展开成员书', async () => {
    const resources = await resolveResources(
      { targets: [target(topicRef('t1'), '主题', 'current_topic')] },
      deps({ b1: 'ready', b2: 'ready' }),
    );
    expect(resources.map(r => r.ref)).toEqual([bookRef('b1'), bookRef('b2')]);
  });

  it('章节 ref 额外产出章节资源，可用性随所属书', async () => {
    const resources = await resolveResources(
      { targets: [target(chapterRef('b1', 'ch1.xhtml'), '第一章')] },
      deps({ b1: 'ready' }),
    );
    expect(resources.map(r => [r.kind, r.availability])).toEqual([
      ['book', 'available'],
      ['chapter', 'available'],
    ]);
  });

  it('选区范围回落到冻结的 currentBook，而不是解析成零资源', async () => {
    const resources = await resolveResources(
      {
        targets: [target(selectionRef('task-1'), '这段话', 'selected_text')],
        focus: { currentBook: { ref: bookRef('b1'), label: '规模' } },
      },
      deps({ b1: 'ready' }),
    );
    expect(resources.map(r => r.ref)).toEqual([bookRef('b1')]);
  });

  it('书已被删除时如实记为 unavailable', async () => {
    const resources = await resolveResources(
      { targets: [target(bookRef('gone'), '删掉的书')] },
      deps({}),
    );
    expect(resources[0]).toMatchObject({ label: '删掉的书', availability: 'unavailable' });
  });

  it('无可解析范围时返回空数组，且不查书库', async () => {
    let loaded = 0;
    const resources = await resolveResources({ targets: [] }, {
      loadBooks: async () => { loaded += 1; return BOOKS; },
      loadTopicBooks: async () => { loaded += 1; return BOOKS; },
      indexStates: async () => new Map(),
    });
    expect(resources).toEqual([]);
    expect(loaded).toBe(0);
  });

  it('只按 id 精确查书目，不整库拉一遍（封面是 base64，整库很贵）', async () => {
    const queried: string[][] = [];
    await resolveResources(
      { targets: [target(bookRef('b1'), 'A'), target(chapterRef('b2', 'ch1.xhtml'), '第一章')] },
      {
        ...deps({ b1: 'ready', b2: 'ready' }),
        loadBooks: async (ids: string[]) => {
          queried.push(ids);
          return BOOKS.filter(b => ids.includes(b.id));
        },
      },
    );
    expect(queried).toEqual([['b1', 'b2']]);
  });

  it('索引态一次批量查完，不是每本一次往返', async () => {
    const calls: string[][] = [];
    await resolveResources(
      { targets: [target(topicRef('t1'), '主题', 'current_topic')] },
      {
        ...deps({}),
        indexStates: async (ids: string[]) => {
          calls.push(ids);
          return new Map(ids.map(id => [id, 'ready' as BookIndexState]));
        },
      },
    );
    expect(calls).toEqual([['b1', 'b2']]);
  });

  it('searchableBookIds 只取就绪的书，章节归到所属书并去重', async () => {
    const resources = await resolveResources(
      { targets: [target(chapterRef('b1', 'ch1.xhtml'), '第一章'), target(bookRef('b2'), 'B')] },
      deps({ b1: 'ready', b2: 'indexing' }),
    );
    expect(searchableBookIds(resources)).toEqual(['b1']);
  });
});

describe('resolveCapabilities', () => {
  const available: ResourceDescriptor[] = [
    { ref: bookRef('b1'), label: '规模', kind: 'book', availability: 'available' },
  ];
  const unindexed: ResourceDescriptor[] = [
    { ref: bookRef('b1'), label: '规模', kind: 'book', availability: 'unindexed' },
  ];
  const webUp = { webAvailable: async () => true };
  const webDown = { webAvailable: async () => false };

  it('不限来源时取书与网的并集', async () => {
    expect(await resolveCapabilities({ sourceConstraint: { mode: 'none' }, resources: available }, webUp))
      .toEqual({ allowedSources: ['book', 'web'] });
    expect(await resolveCapabilities({ sourceConstraint: { mode: 'none' }, resources: unindexed }, webUp))
      .toEqual({ allowedSources: ['web'] });
  });

  it('book_only 遇上未索引的书 → source_unavailable，且不去问联网可用性', async () => {
    let asked = false;
    const result = await resolveCapabilities(
      { sourceConstraint: { mode: 'book_only' }, resources: unindexed },
      { webAvailable: async () => { asked = true; return true; } },
    );
    expect(result.blocked?.reasonCode).toBe('source_unavailable');
    expect(result.allowedSources).toEqual([]);
    expect(asked).toBe(false);
  });

  it('web_required 遇上联网不可用 → tool_unavailable', async () => {
    const result = await resolveCapabilities(
      { sourceConstraint: { mode: 'web_required' }, resources: available },
      webDown,
    );
    expect(result.blocked?.reasonCode).toBe('tool_unavailable');
  });

  it('web_required 时即使书就绪也只走网', async () => {
    expect(await resolveCapabilities({ sourceConstraint: { mode: 'web_required' }, resources: available }, webUp))
      .toEqual({ allowedSources: ['web'] });
  });

  it('两条腿都断 → source_unavailable', async () => {
    const result = await resolveCapabilities(
      { sourceConstraint: { mode: 'none' }, resources: unindexed },
      webDown,
    );
    expect(result.blocked?.reasonCode).toBe('source_unavailable');
  });

  it('no_retrieval 走到研究环说明上游自相矛盾，直接停下', async () => {
    const result = await resolveCapabilities(
      { sourceConstraint: { mode: 'no_retrieval' }, resources: available },
      webUp,
    );
    expect(result.blocked?.reasonCode).toBe('source_unavailable');
    expect(result.blocked?.retryable).toBe(false);
  });
});
