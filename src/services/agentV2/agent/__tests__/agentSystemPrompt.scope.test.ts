/**
 * agentSystemPrompt.scope.test.ts — 「agent 自己定位主题/范围」的 prompt 侧（C.2）
 *
 * 三件事：环境线索三态怎么措辞、全库清单怎么列（含 0 本 / 截断尾注）、
 * 以及旧口径的两处退场——软偏好行不再由生产推导，模板里那句「用户原话见下面的对话消息」
 * 本轮问题只作为末尾 user message 注入，必须不在 system prompt 模板里。
 */
import { describe, it, expect } from 'vitest';

import { assembleTaskPacket, type AgentBookRef, type AgentEnvironment } from '../contextAssembly';
import { AGENT_SYSTEM_PROMPT_TEMPLATE, buildAgentPromptVars, buildAgentSystemPrompt } from '../agentSystemPrompt';
import { buildAgentRunPlan, environmentFromFocus } from '../runPlan';
import { bookRef, chapterRef, topicRef } from '../../protocol';

const BASE = {
  question: '福贵最后剩下了什么？',
  researchSessionId: 'rs_1',
  conversationId: 'conv_1',
};

const books = (count: number): AgentBookRef[] =>
  Array.from({ length: count }, (_, i) => ({ bookId: `b${i + 1}`, title: `书${i + 1}` }));

/** 本组用例只看 prompt 措辞，范围解析一律给「全书架 + 无取材偏好」这份中性结果 */
const scopeOf = (list: AgentBookRef[]) => ({
  taskScope: { topicIds: [], bookIds: [], mode: 'library' as const },
  retrievalGrant: {
    allowedBookIds: list.map(book => book.bookId),
    preferredBookIds: [],
    webAllowed: true,
  },
});

function promptWith(
  input: { books: AgentBookRef[]; environment?: AgentEnvironment; libraryOmitted?: number },
): string {
  return buildAgentSystemPrompt(
    assembleTaskPacket({ ...BASE, ...scopeOf(input.books), ...input }),
    { currentDateLine: 'D', softBookPreference: false },
  );
}

describe('模板本身', () => {
  it('新增两个占位符，且不再声称「用户原话见下面的对话消息」', () => {
    expect(AGENT_SYSTEM_PROMPT_TEMPLATE).toContain('{{environment}}');
    expect(AGENT_SYSTEM_PROMPT_TEMPLATE).toContain('{{libraryContext}}');
    expect(AGENT_SYSTEM_PROMPT_TEMPLATE).not.toContain('用户原话见下面的对话消息');
    expect(AGENT_SYSTEM_PROMPT_TEMPLATE).not.toContain('{{resolvedQuestion}}');
  });

  it('「工作方式」段进 prompt，且行为准则原文保留', () => {
    const prompt = promptWith({ books: books(1) });
    expect(prompt).toContain('先定范围，再查证据');
    expect(prompt).toContain('不要单独写一段说明再等下一轮');
    expect(prompt).toContain('找不到答案就明确说找不到');
    expect(prompt).not.toContain('{{');
  });

  // 书架清单在 prompt 里是截断过的：查书架这条口子必须无条件介绍，否则清单之外的书对模型
  // 永远不存在——它只会在四十本书里挑一本最像的搜
  it('工具清单无条件带上 find_books，且说清「先拿 id 再搜」', () => {
    const prompt = promptWith({ books: books(1) });
    expect(prompt).toContain('- find_books：按书名/作者/关键词查书架');
    expect(prompt).toContain('先用它拿 id');
  });

  it('引用格式规则位于「输出要求」区块内', () => {
    const prompt = promptWith({ books: books(1) });
    const start = prompt.indexOf('<输出要求>');
    const end = prompt.indexOf('</输出要求>');
    const outputRequirements = prompt.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(outputRequirements).toContain('完整标记 [[cite:src_N]]');
    expect(outputRequirements).toContain('Markdown 表格中的引用');
    expect(outputRequirements).toContain('禁止裸写 src_N');
    expect(outputRequirements).toContain('src_48, 49');
    expect(outputRequirements).toContain('不要创建单独的「来源」或「引用」列');
  });
});

describe('libraryContext', () => {
  it('0 本：如实说没有可检索的书', () => {
    const prompt = promptWith({ books: [] });
    expect(prompt).toContain('本轮没有可检索的书');
    expect(prompt).not.toContain(' · id:');
  });

  // 检索范围与范围解析解耦之后：清单列的是硬边界（全部可检索的书），本轮取材倾向
  // 降级成一句建议。prompt 与运行时白名单仍必须说同一件事——列了就一定搜得动。
  it('有取材偏好时：书照列全，另起一句「优先搜」而不是「只能搜」', () => {
    const list = books(3);
    const prompt = buildAgentSystemPrompt(
      assembleTaskPacket({
        ...BASE,
        books: list,
        libraryOmitted: 7,
        taskScope: { topicIds: [], bookIds: ['b2'], mode: 'explicit' },
        retrievalGrant: {
          allowedBookIds: list.map(book => book.bookId),
          preferredBookIds: ['b2'],
          webAllowed: true,
        },
      }),
      { currentDateLine: 'D', softBookPreference: false },
    );
    // 三本都在取值域里：搜哪本由模型判断，不再由前置解析拍板
    expect(prompt).toContain('- 《书1》 · id:b1');
    expect(prompt).toContain('- 《书2》 · id:b2');
    expect(prompt).toContain('- 《书3》 · id:b3');
    expect(prompt).toContain('本轮的问题看起来指向 《书2》，检索时优先搜它');
    expect(prompt).not.toContain('只能搜下面这些书');
    // 硬边界不再收窄，未列出的那几本就该如实报数
    expect(prompt).toContain('书架还有 7 本未列出');
  });

  it('偏好等于全集时不出建议句：那句话没有信息量，反而会让它不敢跨书比较', () => {
    const list = books(3);
    const prompt = buildAgentSystemPrompt(
      assembleTaskPacket({
        ...BASE,
        books: list,
        taskScope: { topicIds: [], bookIds: [], mode: 'library' },
        retrievalGrant: {
          allowedBookIds: list.map(book => book.bookId),
          preferredBookIds: list.map(book => book.bookId),
          webAllowed: true,
        },
      }),
      { currentDateLine: 'D', softBookPreference: false },
    );
    expect(prompt).not.toContain('优先搜它');
  });

  it('1 本：书名（作者）· 真实 bookId', () => {
    const prompt = promptWith({ books: [{ bookId: 'b1', title: '活着', author: '余华' }] });
    expect(prompt).toContain('- 《活着》（余华） · id:b1');
    expect(prompt).not.toContain('未列出');
  });

  it('40 本逐行列出；有截断时尾注还有多少本未列出', () => {
    const full = promptWith({ books: books(40) });
    expect(full.match(/ · id:b\d+/g)).toHaveLength(40);
    expect(full).not.toContain('未列出');

    const truncated = promptWith({ books: books(40), libraryOmitted: 7 });
    expect(truncated).toContain('（书架还有 7 本未列出。）');
  });
});

describe('environment', () => {
  const envText = (environment: AgentEnvironment) =>
    buildAgentPromptVars(assembleTaskPacket({ ...BASE, ...scopeOf(books(1)), books: books(1), environment }), {
      currentDateLine: 'D',
      softBookPreference: false,
    }).environment;

  it('reader：书名 + 作者 + 当前章节', () => {
    expect(envText({ kind: 'reader', bookTitle: '活着', author: '余华', chapter: '第三章' }))
      .toContain('用户当前正在读《活着》（余华），当前章节：第三章。');
  });

  it('workspace：主题名 + 书数，打开了某本书时追加', () => {
    expect(envText({ kind: 'workspace', topicName: '货币史', topicBookCount: 3 }))
      .toContain('用户当前在研究主题「货币史」的画布上；主题下有 3 本书。');
    expect(envText({ kind: 'workspace', topicName: '货币史', topicBookCount: 3, openBookTitle: '货币战争' }))
      .toContain('主题下有 3 本书，正打开《货币战争》。');
  });

  it('workspace：主题成员书逐本列出（「这个主题」的所指要有落点）', () => {
    const text = envText({
      kind: 'workspace',
      topicName: '货币史',
      topicBookCount: 2,
      topicBookTitles: ['货币战争', '债'],
    });
    expect(text).toContain('主题「货币史」下的书：《货币战争》《债》。');
  });

  it('bookshelf：没有特定阅读上下文', () => {
    expect(envText({ kind: 'bookshelf' }))
      .toContain('用户当前在书架页，没有特定的阅读上下文。');
  });

  it('环境线索一律带「不是硬性检索边界 + 指代按当前环境解读」的提醒', () => {
    for (const env of [
      { kind: 'reader', bookTitle: '活着' },
      { kind: 'workspace', topicName: 'T', topicBookCount: 1 },
      { kind: 'bookshelf' },
    ] as AgentEnvironment[]) {
      expect(envText(env)).toContain('不是硬性检索边界');
      expect(envText(env)).toContain('指的就是上面这个环境及其书目');
    }
  });
});

describe('libraryContext 按主题分组', () => {
  it('主题成员书单独成组，其余书归「书架上的其他书」', () => {
    const prompt = promptWith({
      books: [
        { bookId: 'b1', title: '货币战争' },
        { bookId: 'b9', title: '旧书' },
        { bookId: 'b2', title: '债' },
      ],
      environment: {
        kind: 'workspace',
        topicName: '货币史',
        topicBookCount: 2,
        topicBookTitles: ['货币战争', '债'],
        topicBookIds: ['b1', 'b2'],
      },
    });
    expect(prompt).toContain('当前主题「货币史」下的书：\n- 《货币战争》 · id:b1\n- 《债》 · id:b2');
    expect(prompt).toContain('书架上的其他书：\n- 《旧书》 · id:b9');
  });

  it('没有主题成员 id 时保持单组清单', () => {
    const prompt = promptWith({ books: books(2) });
    expect(prompt).not.toContain('当前主题');
    expect(prompt).not.toContain('书架上的其他书');
  });
});

describe('environmentFromFocus', () => {
  it('单书阅读器焦点 → reader，作者从本次书目回查', () => {
    const env = environmentFromFocus(
      {
        currentBook: { ref: bookRef('b1'), label: '《活着》' },
        currentChapter: { ref: chapterRef('b1', 'ch3.html'), label: '第三章' },
      },
      [{ bookId: 'b1', title: '活着', author: '余华' }],
    );
    expect(env).toEqual({ kind: 'reader', bookTitle: '活着', author: '余华', chapter: '第三章' });
  });

  it('主题工作台焦点 → workspace，成员书数取 mentionedResources，openBook 只作环境线索', () => {
    const env = environmentFromFocus(
      {
        currentTopic: { ref: topicRef('货币史'), label: '货币史' },
        mentionedResources: [
          { ref: bookRef('b1'), label: '《货币战争》' },
          { ref: bookRef('b2'), label: '《债》' },
        ],
        openBook: { ref: bookRef('b2'), label: '《债》' },
      },
      [],
    );
    expect(env).toEqual({
      kind: 'workspace',
      topicName: '货币史',
      topicBookCount: 2,
      topicBookTitles: ['货币战争', '债'],
      topicBookIds: ['b1', 'b2'],
      openBookTitle: '债',
    });
  });

  it('书架页（无焦点）→ bookshelf', () => {
    expect(environmentFromFocus(undefined, [])).toEqual({ kind: 'bookshelf' });
    expect(environmentFromFocus({}, [])).toEqual({ kind: 'bookshelf' });
  });
});

describe('softBookPreference 生产侧恒关', () => {
  it('有书可搜也不再推出软偏好，prompt 里没有「优先书内」那一行', () => {
    const plan = buildAgentRunPlan({
      ...BASE,
      ...scopeOf(books(2)),
      books: books(2),
      sourceConstraintMode: 'none',
    });
    expect(plan.softBookPreference).toBe(false);
    const prompt = buildAgentSystemPrompt(plan.packet, {
      currentDateLine: 'D',
      softBookPreference: plan.softBookPreference,
    });
    expect(prompt).not.toContain('优先在书内检索');
  });
});
