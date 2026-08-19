/** 单一 agent loop 的模型可见工具面。 */
import { describe, expect, it } from 'vitest';
import {
  buildAgentTools,
  FETCH_URL,
  FIND_BOOKS,
  IMPORT_TO_BOOKSHELF,
  READ_CONVERSATION,
  READ_OUTLINE,
  SEARCH_BOOK,
  SEARCH_WEB,
  SUBMIT_CANVAS_CHANGE_PLAN,
  WRITE_ARTICLE,
} from '../agent/tools';

function schemas(policy: {
  webAllowed: boolean;
  multiBook: boolean;
  importAllowed?: boolean;
  outlineAllowed?: boolean;
}) {
  // 这一组用例关心的是来源政策与 bookId 旋钮；导入的下发判据有独立用例，默认给放行。
  // 大纲两件默认不下发：这些用例都不在研究主题里，与改造前的期望清单一致
  return buildAgentTools({ importAllowed: true, outlineAllowed: false, ...policy }) as Array<{
    function: {
      name: string;
      parameters: { properties: Record<string, unknown>; required: string[] };
    };
  }>;
}

describe('buildAgentTools', () => {
  it('默认只暴露 agent loop 的检索工具 + 会话回查，不再暴露 Probe/Decision 工具', () => {
    const names = schemas({ webAllowed: true, multiBook: true }).map(tool => tool.function.name);
    expect(names).toEqual([SEARCH_BOOK, FIND_BOOKS, SEARCH_WEB, FETCH_URL, READ_CONVERSATION, IMPORT_TO_BOOKSHELF]);
    expect(names).not.toContain('begin_research');
    expect(names).not.toContain('answer_direct');
    expect(names).not.toContain('request_clarification');
  });

  it('book_only 从模型可见工具面移除联网搜索与抓页，会话回查仍在', () => {
    expect(schemas({ webAllowed: false, multiBook: true }).map(tool => tool.function.name))
      .toEqual([SEARCH_BOOK, FIND_BOOKS, READ_CONVERSATION, IMPORT_TO_BOOKSHELF]);
  });

  it('有目标研究主题才下发大纲三件工具（含生成文章）', () => {
    const without = schemas({ webAllowed: true, multiBook: true }).map(tool => tool.function.name);
    expect(without).not.toContain(READ_OUTLINE);
    expect(without).not.toContain(SUBMIT_CANVAS_CHANGE_PLAN);
    expect(without).not.toContain(WRITE_ARTICLE);
    const withOutline = schemas({ webAllowed: true, multiBook: true, outlineAllowed: true })
      .map(tool => tool.function.name);
    expect(withOutline).toContain(READ_OUTLINE);
    expect(withOutline).toContain(SUBMIT_CANVAS_CHANGE_PLAN);
    expect(withOutline).toContain(WRITE_ARTICLE);
  });

  it('write_article 只有范围与写作指示两个旋钮，没有 topicId（目标主题由入口冻结）', () => {
    const tool = schemas({ webAllowed: true, multiBook: true, outlineAllowed: true })
      .find(item => item.function.name === WRITE_ARTICLE)!;
    expect(Object.keys(tool.function.parameters.properties).sort()).toEqual(['instruction', 'islandId']);
    expect(tool.function.parameters.required).toEqual([]);
  });

  it('只有多书任务才给 search_book 暴露 bookId 定向参数', () => {
    const single = schemas({ webAllowed: true, multiBook: false })[0].function.parameters;
    const multi = schemas({ webAllowed: true, multiBook: true })[0].function.parameters;
    expect(single.properties).not.toHaveProperty('bookId');
    expect(multi.properties).toHaveProperty('bookId');
    expect(single.required).toEqual(['query']);
    expect(multi.required).toEqual(['query']);
  });
});
