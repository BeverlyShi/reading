/**
 * taskScopeResolver.test.ts — 本轮范围解析的验真与降级（方案 §4.3）
 *
 * deps.suggest 全部打桩：这一层的正确性只关乎「模型说了什么之后代码怎么办」，
 * 模型侧（taskScopePrompt.ts）另有自己的边界。九条规则逐条钉死——它们全都是
 * 「错只许朝范围偏大倒」的具体化，放松任何一条都会变成静默失忆。
 */
import { describe, it, expect, vi } from 'vitest';

import { resolveTaskScope, type ScopeSuggestion, type TaskScopeResolverInput } from '../taskScopeResolver';
import { bookRef, topicRef } from '../../protocol';

const BOOKS = [
  { id: 'a1', title: '主题A的书一' },
  { id: 'a2', title: '主题A的书二' },
  { id: 'b1', title: '主题B的书' },
  { id: 'c1', title: '主题C的书' },
];
const TOPICS = [
  { id: 'tA', name: '主题A' },
  { id: 'tB', name: '主题B' },
  { id: 'tC', name: '主题C' },
];
const MEMBERS: Record<string, string[]> = { tA: ['a1', 'a2'], tB: ['b1'], tC: ['c1'] };

const ALL_BOOK_IDS = BOOKS.map(book => book.id);

function inputOf(over: Partial<TaskScopeResolverInput> = {}): TaskScopeResolverInput {
  return {
    question: '主题A和主题B里怎么说的？',
    referents: [],
    recentTurns: [],
    library: { books: BOOKS, topics: TOPICS },
    booksOfTopic: topicId => MEMBERS[topicId] ?? [],
    webAllowed: true,
    ...over,
  };
}

function suggestionOf(over: Partial<ScopeSuggestion> = {}): ScopeSuggestion {
  return { topicIds: [], bookIds: [], mode: 'library', ambiguous: false, reason: '桩', ...over };
}

/** 人在主题 C 的工作台上 */
const TOPIC_C_FOCUS = {
  currentTopic: { ref: topicRef('tC'), label: '主题C' },
  mentionedResources: [{ ref: bookRef('c1'), label: '《主题C的书》' }],
};

function stub(suggestion: Partial<ScopeSuggestion>) {
  return { suggest: vi.fn(async () => suggestionOf(suggestion)) };
}

describe('明确提及压过当前环境（规则 1、2）', () => {
  it('人在主题 C 的页面上问主题 A 和 B：沙箱 = books(A) ∪ books(B)，C 的书不在里面', async () => {
    const resolution = await resolveTaskScope(
      inputOf({ focus: TOPIC_C_FOCUS }),
      stub({ mode: 'explicit', topicIds: ['tA', 'tB'], reason: '问题里点了两个主题' }),
    );

    expect(resolution.scope).toEqual({ topicIds: ['tA', 'tB'], bookIds: [], mode: 'explicit' });
    expect(resolution.grant.preferredBookIds).toEqual(['a1', 'a2', 'b1']);
    expect(resolution.grant.preferredBookIds).not.toContain('c1');
    // 硬边界不随范围收窄：搜哪本由模型自己判断，偏好只是建议
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.degraded).toBe(false);
  });

  it('主题成员书与直接点名的书取并集，重复只算一次', async () => {
    const resolution = await resolveTaskScope(
      inputOf(),
      stub({ mode: 'explicit', topicIds: ['tA'], bookIds: ['a1', 'c1'] }),
    );
    expect(resolution.grant.preferredBookIds).toEqual(['a1', 'a2', 'c1']);
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.scope.bookIds).toEqual(['a1', 'c1']);
  });

  it('部分验真失败（点名 A+B，B 不存在）→ 整体降级放开全书架，不拿剩下的半个范围继续跑', async () => {
    const resolution = await resolveTaskScope(
      inputOf(),
      stub({ mode: 'explicit', bookIds: ['a1', 'ghost'], topicIds: ['tGhost'] }),
    );
    expect(resolution.rejectedIds).toEqual(['tGhost', 'ghost']);
    expect(resolution.scope).toEqual({ topicIds: [], bookIds: [], mode: 'library' });
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.grant.preferredBookIds).toEqual([]);
    expect(resolution.degraded).toBe(true);
    expect(resolution.reason).toContain('tGhost');
  });
});

describe('环境指代（规则 3）', () => {
  it('焦点是主题：范围取自冻结环境，模型给的 id 一概不采信', async () => {
    const resolution = await resolveTaskScope(
      inputOf({ focus: TOPIC_C_FOCUS, question: '这个主题里怎么说的？' }),
      stub({ mode: 'current_environment', topicIds: ['tA'], bookIds: ['a1'] }),
    );
    expect(resolution.scope).toEqual({ topicIds: ['tC'], bookIds: [], mode: 'current_environment' });
    expect(resolution.grant.preferredBookIds).toEqual(['c1']);
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.degraded).toBe(false);
  });

  it('主题环境指代解析出的是研究主题 id（projects.id），沙箱 = 该主题的成员书', async () => {
    // 取值域的 topics 是 projects 表那一份，焦点 ref 里带的必须是同一个 id；
    // 冻结焦点里的展示名只在 label 上，解析一个字都不看它
    const resolution = await resolveTaskScope(
      inputOf({ focus: TOPIC_C_FOCUS, question: '这个主题里怎么说的？' }),
      stub({ mode: 'current_environment' }),
    );
    expect(resolution.scope.topicIds).toEqual(['tC']);
    expect(resolution.scope.topicIds).not.toContain('主题C');
    expect(resolution.grant.preferredBookIds).toEqual(MEMBERS.tC);
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
  });

  it('ref 里塞的是展示名而不是 id → 一个都对不上，整轮降级（P0-1 的故障形态，回归哨兵）', async () => {
    const resolution = await resolveTaskScope(
      inputOf({
        question: '这个主题里怎么说的？',
        focus: {
          currentTopic: { ref: topicRef('主题C'), label: '主题C' },
          mentionedResources: [{ ref: bookRef('c1'), label: '《主题C的书》' }],
        },
      }),
      stub({ mode: 'current_environment' }),
    );
    expect(resolution.scope.mode).toBe('library');
    expect(resolution.degraded).toBe(true);
  });

  it('焦点是单书：沙箱就是那一本', async () => {
    const resolution = await resolveTaskScope(
      inputOf({
        question: '这本书讲了什么？',
        focus: { currentBook: { ref: bookRef('b1'), label: '《主题B的书》' } },
      }),
      stub({ mode: 'current_environment' }),
    );
    expect(resolution.scope).toEqual({ topicIds: [], bookIds: ['b1'], mode: 'current_environment' });
    expect(resolution.grant.preferredBookIds).toEqual(['b1']);
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
  });

  it('书架页（环境里什么都没有）→ 降级放开全书架', async () => {
    const resolution = await resolveTaskScope(inputOf(), stub({ mode: 'current_environment' }));
    expect(resolution.scope.mode).toBe('library');
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.grant.preferredBookIds).toEqual([]);
    expect(resolution.degraded).toBe(true);
  });

  it('环境里的主题已被删除 → 降级，不返回空沙箱', async () => {
    const resolution = await resolveTaskScope(
      inputOf({ focus: { currentTopic: { ref: topicRef('tGone'), label: '已删主题' } } }),
      stub({ mode: 'current_environment' }),
    );
    expect(resolution.scope.mode).toBe('library');
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.grant.preferredBookIds).toEqual([]);
    expect(resolution.degraded).toBe(true);
  });
});

describe('全书架与降级（规则 4~8）', () => {
  it('library：范围为空、沙箱放开全书架，且不算降级', async () => {
    const resolution = await resolveTaskScope(inputOf(), stub({ mode: 'library' }));
    expect(resolution.scope).toEqual({ topicIds: [], bookIds: [], mode: 'library' });
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.grant.preferredBookIds).toEqual([]);
    expect(resolution.degraded).toBe(false);
  });

  it('歧义（「前面那两本」）→ 降级全书架、degraded=true，理由写明', async () => {
    const resolution = await resolveTaskScope(
      inputOf({ question: '前面那两本里怎么说的？' }),
      stub({ mode: 'explicit', topicIds: ['tA'], ambiguous: true, reason: '不确定是哪两本' }),
    );
    expect(resolution.scope.mode).toBe('library');
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.grant.preferredBookIds).toEqual([]);
    expect(resolution.degraded).toBe(true);
    expect(resolution.reason).toContain('不确定是哪两本');
    // 歧义不影响验真记账：模型给过的 id 照样留痕
    expect(resolution.rejectedIds).toEqual([]);
  });

  it('explicit 但所有 id 都被验真丢掉 → 降级全书架，不返回空沙箱', async () => {
    const resolution = await resolveTaskScope(
      inputOf(),
      stub({ mode: 'explicit', topicIds: ['tGhost'], bookIds: ['ghost'] }),
    );
    expect(resolution.scope.mode).toBe('library');
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.rejectedIds).toEqual(['tGhost', 'ghost']);
    expect(resolution.degraded).toBe(true);
  });

  it('沙箱算下来为空（主题真实存在但没有可检索成员书）→ 退回全书架', async () => {
    const resolution = await resolveTaskScope(
      inputOf({ booksOfTopic: () => [] }),
      stub({ mode: 'explicit', topicIds: ['tA'] }),
    );
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.scope.mode).toBe('library');
    expect(resolution.degraded).toBe(true);
  });

  it('suggest 抛错 → 降级全书架，错误不外抛', async () => {
    const resolution = await resolveTaskScope(inputOf(), {
      suggest: vi.fn(async () => {
        throw new Error('模型超时');
      }),
    });
    expect(resolution.scope.mode).toBe('library');
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.grant.preferredBookIds).toEqual([]);
    expect(resolution.degraded).toBe(true);
    expect(resolution.reason).toContain('模型超时');
  });

  it('suggest 返回结构不合法 → 同样降级，不做局部修补', async () => {
    const resolution = await resolveTaskScope(inputOf(), {
      // 生产实现会先抛，这里模拟「桩/未来实现漏了外形校验」的情况
      suggest: vi.fn(async () => ({ mode: '主题', topicIds: 'tA' } as unknown as ScopeSuggestion)),
    });
    expect(resolution.scope.mode).toBe('library');
    expect(resolution.grant.allowedBookIds).toEqual(ALL_BOOK_IDS);
    expect(resolution.grant.preferredBookIds).toEqual([]);
    expect(resolution.degraded).toBe(true);
  });
});

describe('联网政策（规则 9）', () => {
  it('webAllowed 原样透传，解析器不改联网政策', async () => {
    const explicit = await resolveTaskScope(
      inputOf({ webAllowed: false }),
      stub({ mode: 'explicit', topicIds: ['tA'] }),
    );
    expect(explicit.grant.webAllowed).toBe(false);

    const degraded = await resolveTaskScope(
      inputOf({ webAllowed: false }),
      stub({ mode: 'explicit', ambiguous: true }),
    );
    expect(degraded.grant.webAllowed).toBe(false);
  });
});
