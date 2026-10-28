/**
 * manage_topics：主题容器的五个动作（新建 / 改名 / 改状态 / 删除 / 收进主题）。
 *
 * 覆盖：create 一次调用带 items、非法名与重名拒绝、rename 报出改了几处反链、set_status 把
 * 界面文案映射回页头值、delete 的影响面（删几篇主题页、几份原文回未归类）、move 的五种输入
 * 形状（原文短 ID / 链接查重 / 本机文件 / 订阅条目 / 主题总结与概念实体标题）、挪原文只带走总结页与摘录、
 * 目标主题不存在不自动建（要 new_topic）、显式未归类挪出主题、部分失败不影响其余条目。
 * 主题的真源是 questions/ 下的主题文件：表里没有行的（用户自建）照样能改，表里有行、
 * 盘上没文件的旧分组不进候选；归属与影响面都按主题文件的 materialBookIds 算。
 */

import { describe, it, expect, vi } from 'vitest';

import { manageTopics } from '../manageTopics.js';
import type { McpToolDeps } from '../types.js';
import { book, deps, feedItem, topic, wikiPage } from './stubs.js';

const books = [
  book({ id: 'b3f2a1cafe', title: 'Writing effective tools', topicId: 't1', format: 'article' }),
  book({ id: 'b9c11beef0', title: '一篇还没归类的', topicId: null, format: 'article' }),
  book({ id: 'b7d40feed1', title: '正文里引用的那篇', topicId: null, format: 'article' }),
];

/** 旧分组表：主题的身份在文件上，表只是按名字对齐后顺手同步写一份；「旧分组」那一行没有文件 */
const topics = [
  topic({ id: 't1', name: 'Harness' }),
  topic({ id: 't2', name: 'Agent 评测' }),
  topic({ id: 't3', name: '旧分组·读书笔记' }),
];

const pages = [
  wikiPage({ rel: 'questions/Harness.md', type: 'question', status: '部分回答', bookIds: ['b3f2a1cafe'] }),
  // 页头 book_ids 空着，正文里引用了一份资料：归属按 app 算好的 materialBookIds 算
  wikiPage({
    rel: 'questions/Agent 评测.md',
    type: 'question',
    status: '未解答',
    bookIds: [],
    materialBookIds: ['b7d40feed1'],
  }),
  // 用户在 app 里新建的主题只落文件、旧分组表里没有它这一行
  wikiPage({ rel: 'questions/自建主题.md', type: 'question', status: '未解答' }),
  wikiPage({ rel: '输出/agent - verification.md', type: 'output', topic: 'Agent 评测' }),
  wikiPage({ rel: 'sources/Writing effective tools.md', type: 'source', bookId: 'b3f2a1cafe' }),
  // 概念属于主题（页头 parent），正文引用了这份原文：挪原文时它不跟着走
  wikiPage({ rel: 'concepts/工具描述即提示词.md', type: 'concept', bookIds: ['b3f2a1cafe'], topic: 'Harness' }),
];

/** 写工具的依赖：app 独有的那几件全部在场（缺了就是接线出错，另有一条用例盯） */
function writing(patch: Partial<McpToolDeps> = {}): McpToolDeps {
  return deps({
    listBooks: async () => books,
    listTopics: async () => topics,
    listWikiPages: async () => pages,
    createTopic: async name => ({ topicId: 'new-topic-id', rel: `questions/${name}.md` }),
    renameTopic: async () => ({ rel: 'questions/Harness 设计.md', backlinks: 3 }),
    setTopicStatus: async () => {},
    deleteTopic: async () => ({ removedPages: 2 }),
    moveBooksToTopic: async () => {},
    setPageTopic: async () => {},
    saveFeedItemAsBook: async () => ({ bookId: 'bnew000001', created: true }),
    importToBookshelf: async () => [{ status: 'imported', title: '新导入的一篇', bookId: 'bimp000001' }],
    ...patch,
  });
}

type MoveResult = {
  topic: string;
  created_topic?: boolean;
  topic_books?: number;
  summary: string;
  results: Array<Record<string, unknown>>;
};

describe('manage_topics · 入口', () => {
  it('action 缺失或认不出时列出五个动作', async () => {
    await expect(manageTopics({}, writing())).rejects.toThrow(/create \/ rename \/ set_status \/ delete \/ move/);
    await expect(manageTopics({ action: '乱写' }, writing())).rejects.toThrow(/认不出来/);
  });

  it('app 没开（wiki 依赖缺席）时如实说要 app 在跑，不当故障报', async () => {
    await expect(manageTopics({ action: 'create', name: '新主题' }, deps()))
      .rejects.toThrow(/Reading app/);
  });
});

describe('manage_topics · create', () => {
  it('新建主题默认「待研究」，页头落的是未解答', async () => {
    const createTopic = vi.fn(async (name: string) => ({ topicId: 't9', rel: `questions/${name}.md` }));
    const result = await manageTopics(
      { action: 'create', name: '模型评测', intro: '视频模型怎么评。\n关注题目设置' },
      writing({ createTopic }),
    ) as { topic: string; status: string };

    expect(createTopic).toHaveBeenCalledWith('模型评测', '未解答', '视频模型怎么评。 关注题目设置');
    expect(result).toMatchObject({ topic: '模型评测', status: '待研究' });
  });

  it('带 items 一次调用建完并把东西收进去', async () => {
    const moveBooksToTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'create', name: '模型评测', intro: '简介', status: '研究中', items: ['b_b9c11b'] },
      writing({ moveBooksToTopic }),
    ) as MoveResult & { status: string };

    expect(result.status).toBe('研究中');
    expect(moveBooksToTopic).toHaveBeenCalledWith({
      bookIds: ['b9c11beef0'],
      topicId: 'new-topic-id',
      addRel: 'questions/模型评测.md',
      removeRels: [],
    });
    expect(result.results[0]).toMatchObject({ status: '已存在', title: '一篇还没归类的', topic: '模型评测' });
    expect(result.topic_books).toBe(1);
  });

  it('new_topics 一次建几个：各带简介，缺简介、重名的单列失败，这一批里也不许重名', async () => {
    const createTopic = vi.fn(async (name: string) => ({ topicId: `id-${name}`, rel: `questions/${name}.md` }));
    const result = await manageTopics({
      action: 'create',
      new_topics: [
        { name: '大模型评测', intro: '研究怎么评估大模型。' },
        { name: '美债', intro: '弄清收益率。', status: '研究中' },
        { name: '没简介的' },
        { name: 'Harness', intro: '重名' },
        { name: '美债', intro: '同一批重名' },
      ],
    }, writing({ createTopic })) as { results: Array<{ topic: string; status: string; reason?: string }>; summary: string };
    expect(createTopic.mock.calls).toEqual([
      ['大模型评测', '未解答', '研究怎么评估大模型。'],
      ['美债', '部分回答', '弄清收益率。'],
    ]);
    expect(result.results.map(row => row.status)).toEqual(['created', 'created', 'failed', 'failed', 'failed']);
    expect(result.results[2].reason).toMatch(/intro/);
    expect(result.results[3].reason).toMatch(/已有主题叫「Harness」/);
    expect(result.summary).toBe('5 个里新建了 2 个、失败 3 个。');
  });

  it('new_topics 一次建几个时不收 items，什么都不建', async () => {
    const createTopic = vi.fn();
    await expect(manageTopics({
      action: 'create',
      new_topics: [{ name: '甲', intro: '一' }, { name: '乙', intro: '二' }],
      items: ['b3f2a1cafe'],
    }, writing({ createTopic }))).rejects.toThrow(/不收 items/);
    expect(createTopic).not.toHaveBeenCalled();
  });

  it('名字带文件名非法字符时拒绝，不落盘', async () => {
    const createTopic = vi.fn();
    await expect(manageTopics({ action: 'create', name: 'A/B 测试', intro: '简介' }, writing({ createTopic })))
      .rejects.toThrow(/不合法/);
    expect(createTopic).not.toHaveBeenCalled();
  });

  it('没传 intro 时拒绝，说清要写什么，不落盘', async () => {
    const createTopic = vi.fn();
    await expect(manageTopics({ action: 'create', name: '模型评测', intro: '  ' }, writing({ createTopic })))
      .rejects.toThrow(/要传 intro/);
    expect(createTopic).not.toHaveBeenCalled();
  });

  it('已有同名主题时拒绝，引导把东西 move 进已有那个', async () => {
    await expect(manageTopics({ action: 'create', name: 'Harness', intro: '简介' }, writing()))
      .rejects.toThrow(/已有主题叫「Harness」/);
  });
});

describe('manage_topics · 主题的真源是主题文件', () => {
  it('旧分组表里没有的主题（用户自建）照样能改：写入只给文件，表那一侧留空', async () => {
    const renameTopic = vi.fn(async () => ({ rel: 'questions/自建主题 2.md', backlinks: 0 }));
    await manageTopics(
      { action: 'rename', topic: '自建主题', new_name: '自建主题 2' },
      writing({ renameTopic }),
    );
    expect(renameTopic).toHaveBeenCalledWith({ topicId: null, rel: 'questions/自建主题.md' }, '自建主题 2');
  });

  it('表里有行、知识库里没有主题文件的旧分组不是主题，不进候选', async () => {
    await expect(manageTopics({ action: 'set_status', topic: '旧分组·读书笔记', status: '研究中' }, writing()))
      .rejects.toThrow(/没有叫「旧分组·读书笔记」的主题/);
  });
});

describe('manage_topics · rename', () => {
  it('改名返回改了几处反链', async () => {
    const renameTopic = vi.fn(async () => ({ rel: 'questions/Harness 设计.md', backlinks: 3 }));
    const result = await manageTopics(
      { action: 'rename', topic: 'harness', new_name: 'Harness 设计' },
      writing({ renameTopic }),
    ) as { topic: string; renamed_from: string; backlinks_updated: number };

    expect(renameTopic).toHaveBeenCalledWith({ topicId: 't1', rel: 'questions/Harness.md' }, 'Harness 设计');
    expect(result).toMatchObject({ topic: 'Harness 设计', renamed_from: 'Harness', backlinks_updated: 3 });
  });

  it('新名字已被别的主题占用时拒绝', async () => {
    await expect(manageTopics({ action: 'rename', topic: 'Harness', new_name: 'Agent 评测' }, writing()))
      .rejects.toThrow(/已有主题叫「Agent 评测」/);
  });

  it('主题名不命中时给候选，不乱改一个', async () => {
    await expect(manageTopics({ action: 'rename', topic: '哈尼斯', new_name: '新名字' }, writing()))
      .rejects.toThrow(/没有叫「哈尼斯」的主题/);
  });
});

describe('manage_topics · set_status', () => {
  it('界面文案映射回页头值，只动主题文件那一行', async () => {
    const setTopicStatus = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'set_status', topic: 'Harness', status: '阶段完成' },
      writing({ setTopicStatus }),
    ) as { status: string };

    expect(setTopicStatus).toHaveBeenCalledWith('questions/Harness.md', '已回答');
    expect(result.status).toBe('阶段完成');
  });

  it('页头值原样传回来也认', async () => {
    const setTopicStatus = vi.fn(async () => {});
    await manageTopics({ action: 'set_status', topic: 'Harness', status: '部分回答' }, writing({ setTopicStatus }));
    expect(setTopicStatus).toHaveBeenCalledWith('questions/Harness.md', '部分回答');
  });

  it('topics 一次改几个：同一个状态逐个改，不命中的单列失败、不拖累其他的', async () => {
    const setTopicStatus = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'set_status', topics: ['Harness', 'agent 评测', '不存在的主题 XYZ'], status: '阶段完成' },
      writing({ setTopicStatus }),
    ) as { results: Array<{ topic: string; status: string }>; summary: string };
    expect(setTopicStatus.mock.calls).toEqual([['questions/Harness.md', '已回答'], ['questions/Agent 评测.md', '已回答']]);
    expect(result.results.map(row => [row.topic, row.status])).toEqual([
      ['Harness', 'updated'], ['Agent 评测', 'updated'], ['不存在的主题 XYZ', 'failed'],
    ]);
    expect(result.summary).toBe('3 个里改为阶段完成 2 个、失败 1 个。');
  });

  it('三态之外的写法拒绝并列出接受的写法', async () => {
    await expect(manageTopics({ action: 'set_status', topic: 'Harness', status: '完成了' }, writing()))
      .rejects.toThrow(/待研究 \/ 研究中 \/ 阶段完成/);
  });
});

describe('manage_topics · delete', () => {
  it('返回影响面：删了几篇主题页、几份原文回未归类', async () => {
    const deleteTopic = vi.fn(async () => ({ removedPages: 2 }));
    const result = await manageTopics(
      { action: 'delete', topic: 'Harness' },
      writing({ deleteTopic }),
    ) as { removed_topic_pages: number; books_to_uncategorized: number; note: string };

    expect(deleteTopic).toHaveBeenCalledWith({ topicId: 't1', rel: 'questions/Harness.md' });
    expect(result.removed_topic_pages).toBe(2);
    expect(result.books_to_uncategorized).toBe(1);
    expect(result.note).toContain('没有删');
  });

  it('topics 一次删几个：逐个给影响面，不命中的单列失败', async () => {
    const deleteTopic = vi.fn(async () => ({ removedPages: 2 }));
    const result = await manageTopics(
      { action: 'delete', topics: ['Harness', 'Agent 评测', 'harness', '不存在的主题 XYZ'] },
      writing({ deleteTopic }),
    ) as { results: Array<Record<string, unknown>>; summary: string; note: string };
    expect(deleteTopic).toHaveBeenCalledTimes(2);
    expect(result.results).toEqual([
      expect.objectContaining({ topic: '不存在的主题 XYZ', status: 'failed' }),
      { topic: 'Harness', status: 'deleted', removed_topic_pages: 2, books_to_uncategorized: 1 },
      { topic: 'Agent 评测', status: 'deleted', removed_topic_pages: 2, books_to_uncategorized: 1 },
    ]);
    // 「harness」与「Harness」算同一个，只删一次
    expect(result.summary).toBe('3 个里删除了 2 个、失败 1 个。');
    expect(result.note).toContain('逐个说清');
  });

  it('同时挂在别的主题下的资料不算回未归类', async () => {
    const shared = [
      ...pages,
      wikiPage({ rel: 'questions/另一个主题.md', type: 'question', status: '未解答', bookIds: ['b3f2a1cafe'] }),
    ];
    const result = await manageTopics(
      { action: 'delete', topic: 'Harness' },
      writing({ listWikiPages: async () => shared }),
    ) as { books_to_uncategorized: number };
    expect(result.books_to_uncategorized).toBe(0);
  });
});

describe('manage_topics · delete 原文（items）', () => {
  type SourceResult = { action: string; results: Array<Record<string, unknown>>; summary: string; note: string };

  it('按短 ID 删：回执带标题、短 ID、原来所在主题、留下几篇挂在它上面的页面', async () => {
    const deleteBook = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'delete', items: ['b_b3f2a1'] },
      writing({ deleteBook }),
    ) as SourceResult;
    expect(deleteBook).toHaveBeenCalledWith('b3f2a1cafe');
    expect(result.results).toEqual([{
      input: 'b_b3f2a1',
      title: 'Writing effective tools',
      book_id: 'b_b3f2a1',
      topic: 'Harness',
      kept_pages: 1,
      status: 'deleted',
    }]);
    expect(result.summary).toBe('1 个里删除了 1 个、失败 0 个。');
    expect(result.note).toContain('不可恢复');
  });

  it('按一字不差的标题删（不分大小写）；不在主题里的标未归类', async () => {
    const deleteBook = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'delete', items: ['writing effective tools', '一篇还没归类的'] },
      writing({ deleteBook }),
    ) as SourceResult;
    expect(deleteBook.mock.calls).toEqual([['b3f2a1cafe'], ['b9c11beef0']]);
    expect(result.results[1]).toMatchObject({ status: 'deleted', topic: '未归类', kept_pages: 0 });
  });

  it('按链接删：查库里那份；库里没有的单列失败', async () => {
    const deleteBook = vi.fn(async () => {});
    const findBookBySourceUrl = vi.fn(async (url: string) =>
      (url === 'https://arxiv.org/pdf/2312.08935' ? books[2] : null));
    const result = await manageTopics(
      { action: 'delete', items: ['https://arxiv.org/pdf/2312.08935', 'https://example.com/none'] },
      writing({ deleteBook, findBookBySourceUrl }),
    ) as SourceResult;
    expect(deleteBook).toHaveBeenCalledTimes(1);
    expect(deleteBook).toHaveBeenCalledWith('b7d40feed1');
    expect(result.results).toEqual([
      { input: 'https://example.com/none', status: 'failed', reason: '库里没有这个链接的原文' },
      expect.objectContaining({ status: 'deleted', topic: 'Agent 评测' }),
    ]);
  });

  it('标题只是相近：不删，列候选与短 ID，让跟用户确认', async () => {
    const deleteBook = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'delete', items: ['Writing effective'] },
      writing({ deleteBook }),
    ) as SourceResult;
    expect(deleteBook).not.toHaveBeenCalled();
    expect(result.results[0]).toMatchObject({ status: 'failed' });
    expect(result.results[0].reason).toMatch(/Writing effective tools（b_b3f2a1）/);
    expect(result.results[0].reason).toMatch(/跟用户确认/);
  });

  it('总结 / 概念 / 实体的标题不是原文：指去 edit_page；什么都对不上的说没有', async () => {
    const deleteBook = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'delete', items: ['工具描述即提示词', 'zzqqxx'] },
      writing({ deleteBook }),
    ) as SourceResult;
    expect(deleteBook).not.toHaveBeenCalled();
    expect(result.results[0].reason).toMatch(/概念页，不是原文[\s\S]*edit_page/);
    expect(result.results[1].reason).toMatch(/没有叫「zzqqxx」的原文/);
  });

  it('几条指向同一份原文只删一次', async () => {
    const deleteBook = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'delete', items: ['b_b3f2a1', 'Writing effective tools', 'b_b3f2a1'] },
      writing({ deleteBook }),
    ) as SourceResult;
    expect(deleteBook).toHaveBeenCalledTimes(1);
    expect(result.results).toHaveLength(1);
  });

  it('一份删失败只记那一行，其余照删', async () => {
    const deleteBook = vi.fn(async (id: string) => {
      if (id === 'b3f2a1cafe') throw new Error('数据库忙');
    });
    const result = await manageTopics(
      { action: 'delete', items: ['b_b3f2a1', 'b_b9c11b'] },
      writing({ deleteBook }),
    ) as SourceResult;
    expect(deleteBook).toHaveBeenCalledTimes(2);
    expect(result.results[0]).toMatchObject({ status: 'failed', title: 'Writing effective tools', reason: '数据库忙' });
    expect(result.results[1]).toMatchObject({ status: 'deleted', title: '一篇还没归类的' });
    expect(result.summary).toBe('2 个里删除了 1 个、失败 1 个。');
  });

  it('items 与 topic 一起传：主题照旧删，原文另给一份结果', async () => {
    const deleteBook = vi.fn(async () => {});
    const deleteTopic = vi.fn(async () => ({ removedPages: 2 }));
    const result = await manageTopics(
      { action: 'delete', topic: 'Agent 评测', items: ['b_b9c11b'] },
      writing({ deleteBook, deleteTopic }),
    ) as { action: string; topics: Record<string, unknown>; sources: SourceResult };
    expect(deleteBook).toHaveBeenCalledWith('b9c11beef0');
    expect(deleteTopic).toHaveBeenCalledWith({ topicId: 't2', rel: 'questions/Agent 评测.md' });
    expect(result.action).toBe('delete');
    expect(result.topics).toMatchObject({ action: 'delete', topic: 'Agent 评测', removed_topic_pages: 2 });
    expect(result.sources.results[0]).toMatchObject({ status: 'deleted', title: '一篇还没归类的' });
  });

  it('topic / topics 与 items 都没传：报缺参数并两样都提', async () => {
    await expect(manageTopics({ action: 'delete' }, writing())).rejects.toThrow(/topic \/ topics 或 items/);
  });

  it('删原文缺 deleteBook（无头侧误接）如实报要 app', async () => {
    await expect(manageTopics({ action: 'delete', items: ['b_b3f2a1'] }, writing({ deleteBook: undefined })))
      .rejects.toThrow(/Reading app/);
  });
});

describe('manage_topics · move', () => {
  it('原文短 ID → 只改归属，并说清连同几张原文页面（引用它的概念不算、不跟着走）', async () => {
    const setPageTopic = vi.fn(async () => {});
    const moveBooksToTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', topic: 'Agent 评测', items: ['b_b3f2a1'] },
      writing({ moveBooksToTopic, setPageTopic }),
    ) as MoveResult;

    expect(setPageTopic).not.toHaveBeenCalled();
    expect(moveBooksToTopic).toHaveBeenCalledWith({
      bookIds: ['b3f2a1cafe'],
      topicId: 't2',
      addRel: 'questions/Agent 评测.md',
      removeRels: ['questions/Harness.md'],
    });
    expect(result.results[0]).toMatchObject({
      status: '已存在',
      title: 'Writing effective tools',
      book_id: 'b_b3f2a1',
      pages: '连同 1 张原文页面',
    });
    // 原本正文里引用的那份也算这个主题的资料，挪进来这份是第二份
    expect(result.topic_books).toBe(2);
  });

  it('链接已经导过的不重复导，认旧原文只改归属', async () => {
    const importToBookshelf = vi.fn();
    const result = await manageTopics(
      { action: 'move', topic: 'Harness', items: ['https://x.com/a'] },
      writing({
        importToBookshelf,
        findBookBySourceUrl: async () => books[1],
      }),
    ) as MoveResult;

    expect(importToBookshelf).not.toHaveBeenCalled();
    expect(result.results[0]).toMatchObject({ status: '已存在', title: '一篇还没归类的' });
    expect(result.results[0].reason).toContain('已经在库里');
  });

  it('新链接走导入链路，导完落进目标主题', async () => {
    const importToBookshelf = vi.fn(async () => [
      { status: 'imported' as const, title: '新导入的一篇', bookId: 'bimp000001' },
    ]);
    const result = await manageTopics(
      { action: 'move', topic: 'Harness', items: ['https://x.com/new'] },
      writing({ importToBookshelf }),
    ) as MoveResult;

    expect(importToBookshelf).toHaveBeenCalledWith([{ kind: 'url', value: 'https://x.com/new' }]);
    expect(result.results[0]).toMatchObject({ status: '已导入', title: '新导入的一篇', topic: 'Harness' });
  });

  it('本机文件路径按文件导入', async () => {
    const importToBookshelf = vi.fn(async () => [
      { status: 'imported' as const, title: '某讲义', bookId: 'bpdf000001' },
    ]);
    await manageTopics(
      { action: 'move', topic: 'Harness', items: ['~/Desktop/lecture.pdf'] },
      writing({ importToBookshelf }),
    );
    expect(importToBookshelf).toHaveBeenCalledWith([{ kind: 'file', value: '~/Desktop/lecture.pdf' }]);
  });

  it('转写中的媒体如实标转写中，提示稍后用 browse_topics 看', async () => {
    const result = await manageTopics(
      { action: 'move', topic: 'Harness', items: ['https://youtu.be/x'] },
      writing({
        importToBookshelf: async () => [
          { status: 'transcribing' as const, title: '某播客', bookId: 'btrans0001' },
        ],
      }),
    ) as MoveResult;

    expect(result.results[0]).toMatchObject({ status: '转写中' });
    expect(result.results[0].reason).toContain('browse_topics');
  });

  it('导入失败的那一条带原因，不冒充成功', async () => {
    const result = await manageTopics(
      { action: 'move', topic: 'Harness', items: ['https://x.com/bad'] },
      writing({
        importToBookshelf: async () => [
          { status: 'failed' as const, title: 'x.com', reason: '抓取失败' },
        ],
      }),
    ) as MoveResult;
    expect(result.results[0]).toMatchObject({ status: '失败', reason: '抓取失败' });
  });

  it('订阅条目短 ID → 先收录成资料再放进主题', async () => {
    const saveFeedItemAsBook = vi.fn(async () => ({ bookId: 'bnew000001', created: true }));
    const moveBooksToTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', topic: 'Harness', items: ['i1000000'] },
      writing({
        saveFeedItemAsBook,
        moveBooksToTopic,
        findFeedItemsByIdPrefix: async () => [feedItem({ id: 'i1000000-0000', title: '一条更新' })],
      }),
    ) as MoveResult;

    expect(saveFeedItemAsBook).toHaveBeenCalledWith('i1000000-0000');
    expect(moveBooksToTopic).toHaveBeenCalledWith({
      bookIds: ['bnew000001'],
      topicId: 't1',
      addRel: 'questions/Harness.md',
      removeRels: [],
    });
    expect(result.results[0]).toMatchObject({ status: '已导入', title: '一条更新' });
  });

  it('主题页标题 → 只改它页头的归属，不碰正文', async () => {
    const setPageTopic = vi.fn(async () => {});
    const moveBooksToTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', topic: 'Harness', items: ['agent - verification'] },
      writing({ setPageTopic, moveBooksToTopic }),
    ) as MoveResult;

    expect(setPageTopic).toHaveBeenCalledWith('输出/agent - verification.md', 'Harness');
    expect(moveBooksToTopic).not.toHaveBeenCalled();
    expect(result.results[0]).toMatchObject({ status: '已存在', title: 'agent - verification', topic: 'Harness' });
  });

  it('概念页 / 实体页标题 → 和主题总结一样只改页头归属', async () => {
    const setPageTopic = vi.fn(async () => {});
    const moveBooksToTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', topic: 'Agent 评测', items: ['工具描述即提示词'] },
      writing({ setPageTopic, moveBooksToTopic }),
    ) as MoveResult;

    expect(setPageTopic).toHaveBeenCalledWith('concepts/工具描述即提示词.md', 'Agent 评测');
    expect(moveBooksToTopic).not.toHaveBeenCalled();
    expect(result.results[0]).toMatchObject({ status: '已存在', title: '工具描述即提示词', topic: 'Agent 评测' });
    expect(result.results[0].reason).toContain('概念页，只改了归属');
  });

  it('概念页挪到未归类：一定有主题，单条报失败、不写盘', async () => {
    const setPageTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', topic: '未归类', items: ['工具描述即提示词'] },
      writing({ setPageTopic }),
    ) as MoveResult;
    expect(setPageTopic).not.toHaveBeenCalled();
    expect(result.results[0]).toMatchObject({ status: '失败' });
    expect(result.results[0].reason).toContain('是概念页，一定属于某个主题，不能挪到未归类');
  });

  it('显式「未归类」把原文挪出主题；主题总结一定有主题，挪到未归类单条报失败、不写盘', async () => {
    const moveBooksToTopic = vi.fn(async () => {});
    const setPageTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', topic: '未归类', items: ['b_b3f2a1', 'agent - verification'] },
      writing({ moveBooksToTopic, setPageTopic }),
    ) as MoveResult;

    expect(moveBooksToTopic).toHaveBeenCalledWith({
      bookIds: ['b3f2a1cafe'],
      topicId: null,
      addRel: null,
      removeRels: ['questions/Harness.md'],
    });
    expect(setPageTopic).not.toHaveBeenCalled();
    expect(result.results[1]).toMatchObject({ input: 'agent - verification', status: '失败' });
    expect(result.results[1].reason).toContain('不能挪到未归类');
    expect(result.topic_books).toBeUndefined();
    expect(result.summary).toContain('未归类');
  });

  it('topic 传了多个主题：单一归属，直接报错，什么都不动', async () => {
    const moveBooksToTopic = vi.fn(async () => {});
    const setPageTopic = vi.fn(async () => {});
    await expect(manageTopics(
      { action: 'move', topic: ['Harness', '另一个'], items: ['b_b3f2a1'] },
      writing({ moveBooksToTopic, setPageTopic }),
    )).rejects.toThrow('topic 只能给一个主题');
    expect(moveBooksToTopic).not.toHaveBeenCalled();
    expect(setPageTopic).not.toHaveBeenCalled();
  });

  it('topic 写成单元素数组照收', async () => {
    const setPageTopic = vi.fn(async () => {});
    await manageTopics(
      { action: 'move', topic: ['Harness'], items: ['agent - verification'] },
      writing({ setPageTopic }),
    );
    expect(setPageTopic).toHaveBeenCalledWith('输出/agent - verification.md', 'Harness');
  });

  it('目标主题不存在时不自动建，给候选并说要 new_topic=true', async () => {
    const createTopic = vi.fn();
    await expect(manageTopics(
      { action: 'move', topic: 'LLM 评测', items: ['b_b3f2a1'] },
      writing({ createTopic }),
    )).rejects.toThrow(/new_topic=true/);
    expect(createTopic).not.toHaveBeenCalled();
  });

  it('确认过之后带 new_topic=true 才新建并收录', async () => {
    const createTopic = vi.fn(async (name: string) => ({ topicId: 't9', rel: `questions/${name}.md` }));
    const result = await manageTopics(
      { action: 'move', topic: 'LLM 评测', items: ['b_b3f2a1'], new_topic: true, intro: 'LLM 怎么评' },
      writing({ createTopic }),
    ) as MoveResult;

    expect(createTopic).toHaveBeenCalledWith('LLM 评测', '未解答', 'LLM 怎么评');
    expect(result).toMatchObject({ topic: 'LLM 评测', created_topic: true });
  });

  it('new_topic=true 新建时也要 intro，缺了不建', async () => {
    const createTopic = vi.fn();
    await expect(manageTopics(
      { action: 'move', topic: 'LLM 评测', items: ['b_b3f2a1'], new_topic: true },
      writing({ createTopic }),
    )).rejects.toThrow(/要传 intro/);
    expect(createTopic).not.toHaveBeenCalled();
  });

  it('认不出形状的那一条标失败，其余照常执行（不整批回滚）', async () => {
    const moveBooksToTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', topic: 'Agent 评测', items: ['???', 'b_b3f2a1'] },
      writing({ moveBooksToTopic }),
    ) as MoveResult;

    expect(result.results[0]).toMatchObject({ status: '失败', input: '???' });
    expect(result.results[0].reason).toContain('不认识的输入');
    expect(result.results[1].status).toBe('已存在');
    expect(moveBooksToTopic).toHaveBeenCalledTimes(1);
    expect(result.summary).toContain('失败 1 条');
  });

  it('rsshub:// 不是一篇内容，指回 manage_feeds', async () => {
    const result = await manageTopics(
      { action: 'move', topic: 'Harness', items: ['rsshub://twitter/user/x'] },
      writing(),
    ) as MoveResult;
    expect(result.results[0]).toMatchObject({ status: '失败' });
    expect(result.results[0].reason).toContain('manage_feeds');
  });

  it('一条 items 都没给时说清能传什么，并让先列候选给用户确认', async () => {
    await expect(manageTopics({ action: 'move', topic: 'Harness' }, writing()))
      .rejects.toThrow(/check_feeds 或 browse_topics/);
  });
});

describe('manage_topics · move from_topic（整个主题一次搬）', () => {
  type FromResult = MoveResult & { from_topic: string; note: string; results_note?: string };

  it('把一个主题的全部原文挪过去；页面不动，note 说还剩几篇、主题本身没删', async () => {
    const moveBooksToTopic = vi.fn(async () => {});
    const setPageTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', from_topic: 'Harness', topic: 'Agent 评测' },
      writing({ moveBooksToTopic, setPageTopic }),
    ) as FromResult;

    expect(moveBooksToTopic).toHaveBeenCalledWith({
      bookIds: ['b3f2a1cafe'], topicId: 't2', addRel: 'questions/Agent 评测.md', removeRels: ['questions/Harness.md'],
    });
    expect(setPageTopic).not.toHaveBeenCalled();
    expect(result.from_topic).toBe('Harness');
    expect(result.results).toHaveLength(1);
    expect(result.topic_books).toBe(2);
    expect(result.note).toContain('「Harness」还剩 0 份原文、1 篇总结 / 概念 / 实体');
    expect(result.note).toContain('要删用 delete');
  });

  it('with_pages=true 连同总结 / 概念 / 实体一起挪（合并主题），搬完说它空了', async () => {
    const setPageTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', from_topic: 'Harness', topic: 'Agent 评测', with_pages: true },
      writing({ setPageTopic }),
    ) as FromResult;

    expect(setPageTopic).toHaveBeenCalledWith('concepts/工具描述即提示词.md', 'Agent 评测');
    expect(result.results.map(row => row.status)).toEqual(['已存在', '已存在']);
    expect(result.note).toContain('「Harness」现在空了，主题本身没有删；要删用 delete');
  });

  it('from_topic=未归类：不属于任何主题的原文全放进目标主题', async () => {
    const moveBooksToTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', from_topic: '未归类', topic: 'Harness' },
      writing({ moveBooksToTopic }),
    ) as FromResult;

    expect(moveBooksToTopic).toHaveBeenCalledTimes(1);
    expect(moveBooksToTopic).toHaveBeenCalledWith({
      bookIds: ['b9c11beef0'], topicId: 't1', addRel: 'questions/Harness.md', removeRels: [],
    });
    expect(result.from_topic).toBe('未归类');
    expect(result.note).not.toContain('要删用 delete');
  });

  it('from_topic 与 items 并用取并集', async () => {
    const moveBooksToTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', from_topic: '未归类', topic: 'Harness', items: ['agent - verification'] },
      writing({ moveBooksToTopic }),
    ) as FromResult;
    expect(result.results).toHaveLength(2);
    expect(result.results[1]).toMatchObject({ title: 'agent - verification', topic: 'Harness' });
  });

  it('from_topic 与 topic 是同一个 → 拒绝，什么都不动', async () => {
    const moveBooksToTopic = vi.fn(async () => {});
    await expect(manageTopics({ action: 'move', from_topic: 'Harness', topic: 'harness' }, writing({ moveBooksToTopic })))
      .rejects.toThrow(/同一个[\s\S]*本次没有动任何东西/);
    await expect(manageTopics({ action: 'move', from_topic: '未归类', topic: 'Unsorted' }, writing({ moveBooksToTopic })))
      .rejects.toThrow(/同一个/);
    expect(moveBooksToTopic).not.toHaveBeenCalled();
  });

  it('with_pages 挪到未归类 → 整批拒绝，原文也不动', async () => {
    const moveBooksToTopic = vi.fn(async () => {});
    const setPageTopic = vi.fn(async () => {});
    await expect(manageTopics(
      { action: 'move', from_topic: 'Harness', topic: '未归类', with_pages: true },
      writing({ moveBooksToTopic, setPageTopic }),
    )).rejects.toThrow(/不能挪到未归类[\s\S]*本次没有动任何东西/);
    expect(moveBooksToTopic).not.toHaveBeenCalled();
    expect(setPageTopic).not.toHaveBeenCalled();
  });

  it('from_topic 不命中 → 给候选，不动任何东西', async () => {
    const moveBooksToTopic = vi.fn(async () => {});
    await expect(manageTopics({ action: 'move', from_topic: 'Harnes 设计', topic: 'Agent 评测' }, writing({ moveBooksToTopic })))
      .rejects.toThrow(/Harness[\s\S]*本次没有动任何东西/);
    expect(moveBooksToTopic).not.toHaveBeenCalled();
  });

  it('结果超过 30 行 → 只列前 30 行与失败行，计数照算全部', async () => {
    const many = Array.from({ length: 35 }, (_, i) =>
      book({ id: `bm${String(i).padStart(4, '0')}ff`, title: `第 ${i} 篇`, topicId: null, format: 'article' }));
    const items = many.map(item => `b_${item.id.slice(0, 6)}`);
    items.splice(32, 0, '???');
    const result = await manageTopics(
      { action: 'move', topic: 'Harness', items },
      writing({ listBooks: async () => many }),
    ) as FromResult;
    expect(result.results).toHaveLength(31);
    expect(result.results[30]).toMatchObject({ input: '???', status: '失败' });
    expect(result.summary).toContain('36 条里成功 35 条、失败 1 条');
    expect(result.results_note).toContain('共 36 条');
  });
});

describe('manage_topics · 英文界面', () => {
  const english = (patch: Partial<McpToolDeps> = {}) => writing({ uiLanguage: async () => 'en', ...patch });

  it('状态的英文写法也认，页头照旧落中文值；回执的状态与 note 是英文', async () => {
    const setTopicStatus = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'set_status', topic: 'Harness', status: 'done for now' },
      english({ setTopicStatus }),
    ) as { status: string; note: string };
    expect(setTopicStatus).toHaveBeenCalledWith('questions/Harness.md', '已回答');
    expect(result.status).toBe('Done for now');
    expect(result.note).toBe('"Harness" is now Done for now; the grouping on the app\'s topic home page follows.');

    const createTopic = vi.fn(async (name: string) => ({ topicId: 't9', rel: `questions/${name}.md` }));
    const created = await manageTopics(
      { action: 'create', name: 'Evals', intro: 'How to evaluate models.', status: 'In progress' },
      english({ createTopic }),
    ) as { status: string; note: string };
    expect(createTopic).toHaveBeenCalledWith('Evals', '部分回答', 'How to evaluate models.');
    expect(created.status).toBe('In progress');
    expect(created.note).toMatch(/^Created topic "Evals"\. To add items use move/);
  });

  it('中文界面下也认英文状态名（入参别名不看界面语言）', async () => {
    const setTopicStatus = vi.fn(async () => {});
    await manageTopics({ action: 'set_status', topic: 'Harness', status: 'To research' }, writing({ setTopicStatus }));
    expect(setTopicStatus).toHaveBeenCalledWith('questions/Harness.md', '未解答');
  });

  it('报错是英文：未知状态列英文写法、主题不存在给候选、缺 intro', async () => {
    await expect(manageTopics({ action: 'set_status', topic: 'Harness', status: 'finished' }, english()))
      .rejects.toThrow(/^Unrecognized status "finished"/);
    await expect(manageTopics({ action: 'rename', topic: 'Quantum', new_name: 'X' }, english()))
      .rejects.toThrow(/^No topic named "Quantum"/);
    await expect(manageTopics({ action: 'create', name: 'Evals' }, english()))
      .rejects.toThrow(/requires intro[\s\S]*Nothing was changed/);
    await expect(manageTopics({ action: 'move', topic: '不存在的主题', items: ['b_b9c11b'] }, english()))
      .rejects.toThrow(/new_topic=true and intro/);
  });

  it('「Unsorted」认作未归类；结果状态、原因与 summary 都是英文', async () => {
    const moveBooksToTopic = vi.fn(async () => {});
    const result = await manageTopics(
      { action: 'move', topic: 'Unsorted', items: ['b_b3f2a1', 'agent - verification'] },
      english({ moveBooksToTopic }),
    ) as MoveResult & { note: string };
    expect(moveBooksToTopic).toHaveBeenCalledWith(expect.objectContaining({ bookIds: ['b3f2a1cafe'], addRel: null }));
    expect(result.topic).toBe('Unsorted');
    expect(result.results[0]).toMatchObject({ status: 'already in library', topic: 'Unsorted' });
    expect(result.results[1]).toMatchObject({ status: 'failed' });
    expect(result.results[1].reason).toMatch(/cannot be moved to Unsorted/);
    expect(result.summary).toBe('1 of 2 succeeded, 1 failed; these are now in Unsorted.');
    expect(result.note).toMatch(/parked in "待整理"/);
  });

  it('挪进主题：summary 报这个主题现在有几份原文', async () => {
    const result = await manageTopics(
      { action: 'move', topic: 'Harness', items: ['b_b9c11b'] },
      english(),
    ) as MoveResult & { note: string };
    expect(result.results[0]).toMatchObject({ status: 'already in library', topic: 'Harness' });
    expect(result.summary).toBe('1 of 1 succeeded, 0 failed; "Harness" now has 2 source(s).');
    expect(result.note).toMatch(/^Concepts, entities and excerpts attached to a source move with it/);
  });
});
