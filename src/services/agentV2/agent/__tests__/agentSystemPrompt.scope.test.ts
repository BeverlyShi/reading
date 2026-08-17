/**
 * agentSystemPrompt.scope.test.ts — 「agent 自己定位主题/范围」的 prompt 侧（C.2）
 *
 * 三件事：环境线索三态怎么措辞、书目段只列「眼前的书」并统一指路 find_books、
 * 以及旧口径的三处退场——全书架清单、取材偏好句、以及模板里那句「用户原话见下面的对话消息」
 * （本轮问题只作为末尾 user message 注入，必须不在 system prompt 模板里）。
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

describe('libraryContext（只列眼前的书）', () => {
  it('0 本可检索：如实说没有可检索的书，也不指路查书架', () => {
    const prompt = promptWith({ books: [] });
    expect(prompt).toContain('本轮没有可检索的书');
    expect(prompt).not.toContain(' · id:');
    expect(prompt).not.toContain('书架上的其他书不在此列');
  });

  it('阅读器情境：只列在读那本，带真 id', () => {
    const prompt = promptWith({
      books: [{ bookId: 'b1', title: '活着', author: '余华' }, { bookId: 'b2', title: '债' }],
      environment: { kind: 'reader', bookTitle: '活着', bookId: 'b1', author: '余华' },
    });
    expect(prompt).toContain('用户正在读的这本书');
    expect(prompt).toContain('- 《活着》（余华） · id:b1');
    expect(prompt).not.toContain('id:b2');
  });

  it('主题情境：只列主题成员书，成员书落在展示清单之外也照样列得出来', () => {
    const prompt = buildAgentSystemPrompt(
      assembleTaskPacket({
        ...BASE,
        // 展示清单只有 b1，b41 只在全量索引里——沙箱是全量的，它必须列得出、也搜得动
        books: [{ bookId: 'b1', title: '货币战争' }],
        libraryIndex: [{ bookId: 'b1', title: '货币战争' }, { bookId: 'b41', title: '债' }],
        environment: {
          kind: 'workspace',
          topicName: '货币史',
          topicBookCount: 2,
          topicBookTitles: ['货币战争', '债'],
          topicBookIds: ['b1', 'b41'],
        },
        taskScope: { topicIds: [], bookIds: [], mode: 'library' },
        retrievalGrant: { allowedBookIds: ['b1', 'b41'], preferredBookIds: [], webAllowed: true },
      }),
      { currentDateLine: 'D', softBookPreference: false },
    );
    expect(prompt).toContain('当前主题「货币史」下的书');
    expect(prompt).toContain('- 《货币战争》 · id:b1');
    expect(prompt).toContain('- 《债》 · id:b41');
  });

  it('书架页情境：一本都不列，只留查书架的指路句', () => {
    const prompt = promptWith({ books: books(3), environment: { kind: 'bookshelf' } });
    expect(prompt).not.toContain(' · id:');
    expect(prompt).toContain('书架上的其他书不在此列');
  });

  it('三种情境都给 find_books 指路句；不再有偏好句与「书架上的其他书」清单', () => {
    const environments: AgentEnvironment[] = [
      { kind: 'reader', bookTitle: '书1', bookId: 'b1' },
      { kind: 'workspace', topicName: 'T', topicBookCount: 1, topicBookIds: ['b1'] },
      { kind: 'bookshelf' },
    ];
    for (const environment of environments) {
      const prompt = promptWith({ books: books(3), environment });
      expect(prompt).toContain('用 find_books 按书名/作者/关键词查到 bookId，再用 search_book 检索。');
      expect(prompt).not.toContain('优先搜它');
      expect(prompt).not.toContain('书架上的其他书：');
      expect(prompt).not.toContain('未列出');
    }
  });

  it('取材偏好不再出建议句：搜哪本是模型在循环里的判断', () => {
    const list = books(3);
    const prompt = buildAgentSystemPrompt(
      assembleTaskPacket({
        ...BASE,
        books: list,
        libraryOmitted: 7,
        environment: { kind: 'reader', bookTitle: '书1', bookId: 'b1' },
        taskScope: { topicIds: [], bookIds: ['b2'], mode: 'explicit' },
        retrievalGrant: {
          allowedBookIds: list.map(book => book.bookId),
          preferredBookIds: ['b2'],
          webAllowed: true,
        },
      }),
      { currentDateLine: 'D', softBookPreference: false },
    );
    expect(prompt).not.toContain('优先搜它');
    expect(prompt).not.toContain('只能搜下面这些书');
    // 书架剩下多少本不再报数：清单本身就不列了，报一个数只会让模型以为清单被截断
    expect(prompt).not.toContain('书架还有 7 本未列出');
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

describe('environmentFromFocus', () => {
  it('单书阅读器焦点 → reader，书 id 从 ref 解出、作者从本次书目回查', () => {
    const env = environmentFromFocus(
      {
        currentBook: { ref: bookRef('b1'), label: '《活着》' },
        currentChapter: { ref: chapterRef('b1', 'ch3.html'), label: '第三章' },
      },
      [{ bookId: 'b1', title: '活着', author: '余华' }],
    );
    expect(env).toEqual({
      kind: 'reader',
      bookTitle: '活着',
      bookId: 'b1',
      author: '余华',
      chapter: '第三章',
    });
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
