/**
 * manage_topics：只管主题本身的四个动作（新建 / 改名 / 改状态 / 删除；挪动、导入、删资料在 manage_files）。
 *
 * 覆盖：create 非法名与重名拒绝、传了 items 说清没生效、rename 报出改了几处反链、set_status 把
 * 界面文案映射回页头值、delete 的影响面（删几篇页面、几份资料回待整理、几份交给别的主题）、
 * move 与 delete items 指去 manage_files。
 * 主题的真源是 questions/ 下的主题文件：表里没有行的（用户自建）照样能改，表里有行、
 * 盘上没文件的旧分组不进候选；归属与影响面都按主题文件的 materialBookIds 算。
 */

import { describe, it, expect, vi } from 'vitest';

import { manageTopics } from '../manageTopics.js';
import type { McpToolDeps } from '../types.js';
import { book, deps, topic, wikiPage } from './stubs.js';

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
    deleteTopic: async () => ({ removedPages: 2, booksToInbox: 1, booksHandedOver: 0 }),
    ...patch,
  });
}

describe('manage_topics · 入口', () => {
  it('action 缺失或认不出时列出四个动作；move 指去 manage_files', async () => {
    await expect(manageTopics({}, writing())).rejects.toThrow(/create \/ rename \/ set_status \/ delete。/);
    await expect(manageTopics({ action: 'move', topic: 'Harness', items: ['b_b9c11b'] }, writing()))
      .rejects.toThrow(/manage_files 的 import[\s\S]*manage_files 的 move/);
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

  it('create 不再收 items：照常建主题，note 说清没放进去、该用 manage_files', async () => {
    const createTopic = vi.fn(async (name: string) => ({ topicId: 't9', rel: `questions/${name}.md` }));
    const result = await manageTopics(
      { action: 'create', name: '模型评测', intro: '简介', status: '研究中', items: ['b_b9c11b'] },
      writing({ createTopic }),
    ) as { status: string; note: string; results?: unknown };
    expect(createTopic).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('研究中');
    expect(result.results).toBeUndefined();
    expect(result.note).toMatch(/不再收 items[\s\S]*manage_files 的 import[\s\S]*manage_files 的 move/);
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

  it('已有同名主题时拒绝', async () => {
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
  it('返回影响面：删了几篇页面、几份资料回待整理、几份交给了别的主题（app 侧数好）', async () => {
    const deleteTopic = vi.fn(async () => ({ removedPages: 2, booksToInbox: 3, booksHandedOver: 1 }));
    const result = await manageTopics(
      { action: 'delete', topic: 'Harness' },
      writing({ deleteTopic }),
    ) as { removed_pages: number; books_to_inbox: number; books_handed_over: number; note: string };

    expect(deleteTopic).toHaveBeenCalledWith({ topicId: 't1', rel: 'questions/Harness.md' });
    expect(result).toMatchObject({ removed_pages: 2, books_to_inbox: 3, books_handed_over: 1 });
    expect(result.note).toMatch(/2 篇页面[\s\S]*3 份回到了「待整理」[\s\S]*1 份别的主题有替身/);
  });

  it('topics 一次删几个：逐个给影响面，不命中的单列失败', async () => {
    const deleteTopic = vi.fn(async () => ({ removedPages: 2, booksToInbox: 1, booksHandedOver: 0 }));
    const result = await manageTopics(
      { action: 'delete', topics: ['Harness', 'Agent 评测', 'harness', '不存在的主题 XYZ'] },
      writing({ deleteTopic }),
    ) as { results: Array<Record<string, unknown>>; summary: string; note: string };
    expect(deleteTopic).toHaveBeenCalledTimes(2);
    expect(result.results).toEqual([
      expect.objectContaining({ topic: '不存在的主题 XYZ', status: 'failed' }),
      { topic: 'Harness', status: 'deleted', removed_pages: 2, books_to_inbox: 1, books_handed_over: 0 },
      { topic: 'Agent 评测', status: 'deleted', removed_pages: 2, books_to_inbox: 1, books_handed_over: 0 },
    ]);
    // 「harness」与「Harness」算同一个，只删一次
    expect(result.summary).toBe('3 个里删除了 2 个、失败 1 个。');
    expect(result.note).toContain('逐个说清');
  });

  it('只传 items（想删资料）：指去 manage_files 的 delete，什么都不删', async () => {
    const deleteTopic = vi.fn();
    await expect(manageTopics({ action: 'delete', items: ['b_b3f2a1'] }, writing({ deleteTopic })))
      .rejects.toThrow(/manage_files 的 delete/);
    expect(deleteTopic).not.toHaveBeenCalled();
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
    expect(created.note).toMatch(/^Created topic "Evals"\. To add things use manage_files/);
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
    await expect(manageTopics({ action: 'move', topic: 'Harness', items: ['b_b9c11b'] }, english()))
      .rejects.toThrow(/manage_files move/);
  });
});
