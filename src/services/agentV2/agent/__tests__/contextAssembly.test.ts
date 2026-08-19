/**
 * contextAssembly.test.ts — 冻结任务包归一化 + system prompt 组装（硬切阶段 3）
 */
import { describe, it, expect } from 'vitest';

import { assembleTaskPacket } from '../contextAssembly';
import {
  AGENT_SYSTEM_PROMPT_TEMPLATE, OUTLINE_BRIEF_SECTION, OUTLINE_WORKFLOW_SECTION,
  buildAgentSystemPrompt, resolveAgentPrompt,
} from '../agentSystemPrompt';

const BASE = {
  question: '  福贵最后剩下了什么？  ',
  books: [{ bookId: 'b1', title: '活着', author: '余华' }],
  taskScope: { topicIds: [], bookIds: [], mode: 'library' as const },
  retrievalGrant: { allowedBookIds: ['b1'],
  preferredBookIds: ['b1'], webAllowed: true },
  researchSessionId: 'rs_1',
  conversationId: 'conv_1',
};

describe('assembleTaskPacket', () => {
  it('去重书目、补空书名、按书数派生 multiBook；可检索范围取自检索沙箱', () => {
    const packet = assembleTaskPacket({
      ...BASE,
      books: [
        { bookId: 'b1', title: ' 活着 ' },
        { bookId: 'b1', title: '活着（重复）' },
        { bookId: ' ', title: '空 id' },
        { bookId: 'b2', title: '  ' },
      ],
      retrievalGrant: { allowedBookIds: ['b1', ' b1 ', '  ', 'b2'],
      preferredBookIds: ['b1', ' b1 ', '  ', 'b2'], webAllowed: true },
    });
    expect(packet.searchableBookIds).toEqual(['b1', 'b2']);
    expect(packet.bookTitles.get('b2')).toBe('b2');
    expect(packet.policy.multiBook).toBe(true);
    expect(packet.question).toBe('福贵最后剩下了什么？');
  });

  // 全库索引是 find_books 的匹配底表：它必须与展示清单分开存，否则清单一截断，
  // 第 41 本书连「查得到」都做不到
  it('全库索引与展示清单分开冻结，走同一把归一尺子', () => {
    const packet = assembleTaskPacket({
      ...BASE,
      books: [{ bookId: 'b1', title: '活着', author: '余华' }],
      libraryIndex: [
        { bookId: 'b1', title: ' 活着 ', author: ' 余华 ' },
        { bookId: 'b1', title: '活着（重复）' },
        { bookId: ' ', title: '空 id' },
        { bookId: 'b41', title: '  ' },
      ],
    });
    expect(packet.bookContext.books.map(book => book.bookId)).toEqual(['b1']);
    expect(packet.libraryIndex).toEqual([
      { bookId: 'b1', title: '活着', author: '余华' },
      { bookId: 'b41', title: 'b41' },
    ]);
  });

  it('不给全库索引即沿用展示书目（Lab / 单测没有第二份清单）', () => {
    const packet = assembleTaskPacket(BASE);
    expect(packet.libraryIndex).toEqual(packet.bookContext.books);
  });

  // 检索沙箱与范围解析解耦之后最要紧的一条行为变化：范围收窄到一本，bookId 旋钮也不能消失。
  // 改造前 multiBook 按沙箱算，这种情形下 tools.ts 会把 bookId 参数整个从 schema 里摘掉——
  // 那时是对的（沙箱外搜不动），现在则会把「搜哪本」这个判断从模型手里夺走。
  it('范围只指向一本、书架还有别的书：multiBook 仍为真，软偏好记那一本', () => {
    const packet = assembleTaskPacket({
      ...BASE,
      books: [{ bookId: 'b1', title: '活着' }, { bookId: 'b2', title: '许三观卖血记' }],
      taskScope: { topicIds: [], bookIds: ['b1'], mode: 'explicit' },
      retrievalGrant: {
        allowedBookIds: ['b1', 'b2'],
        preferredBookIds: ['b1'],
        webAllowed: true,
      },
    });
    expect(packet.searchableBookIds).toEqual(['b1', 'b2']);
    expect(packet.policy.multiBook).toBe(true);
    expect(packet.retrievalGrant.preferredBookIds).toEqual(['b1']);
  });

  it('软偏好收敛在硬边界内：偏好里那本不在可检索范围时直接丢掉', () => {
    const packet = assembleTaskPacket({
      ...BASE,
      books: [{ bookId: 'b1', title: '活着' }],
      retrievalGrant: {
        allowedBookIds: ['b1'],
        // b9 不在硬边界里：留着它只会让 prompt 建议一本模型根本搜不动的书
        preferredBookIds: ['b1', 'b9'],
        webAllowed: true,
      },
    });
    expect(packet.retrievalGrant.preferredBookIds).toEqual(['b1']);
  });

  it('单书会话 multiBook=false，webAllowed 缺省为真', () => {
    const packet = assembleTaskPacket(BASE);
    expect(packet.policy).toEqual({
      webAllowed: true, multiBook: false, importAllowed: false, outlineAllowed: false,
      extractionTurn: false,
    });
    // 不传召回记忆 = 无摘要 + 空轮次（Lab / 单测路径行为不变）
    expect(packet.recalledMemories).toEqual({ recentTurns: [] });
  });

  it('有目标研究主题才派生 outlineAllowed，大纲上下文与 taskId 原样冻进包里', () => {
    const bare = assembleTaskPacket(BASE);
    expect(bare.policy.outlineAllowed).toBe(false);
    expect(bare.policy.extractionTurn).toBe(false);
    expect(bare.outline).toBeUndefined();
    // Lab 观测壳 / 单测没有真任务：taskId 缺省即空串，写工具据此不归属任何任务
    expect(bare.taskId).toBe('');

    const outline = {
      topicId: 'p1',
      digest: { topicId: 'p1', outlineVersion: 2, chapters: 1, claims: 3, questions: 0, inbox: 0 },
      extraction: { topicId: 'p1', sourceMessageIds: ['m_1', 'm_2'] },
    };
    const packet = assembleTaskPacket({ ...BASE, outline, taskId: 'task_1' });
    expect(packet.policy.outlineAllowed).toBe(true);
    // 冻了提炼载荷 = 提炼轮；只有主题没有载荷的那档见下面 prompt 的三档断言
    expect(packet.policy.extractionTurn).toBe(true);
    expect(packet.outline).toEqual(outline);
    expect(packet.taskId).toBe('task_1');
  });

  it('召回记忆：空内容轮次丢弃、内容 trim、不给摘要即无摘要', () => {
    const packet = assembleTaskPacket({
      ...BASE,
      recalledMemories: {
        recentTurns: [
          { role: 'user', content: ' 上一个问题 ' },
          { role: 'assistant', content: '   ' },
          { role: 'assistant', content: '上一次的答案' },
        ],
      },
    });
    expect(packet.recalledMemories.summary).toBeUndefined();
    expect(packet.recalledMemories.recentTurns).toEqual([
      { role: 'user', content: '上一个问题' },
      { role: 'assistant', content: '上一次的答案' },
    ]);
  });

  it('问答对任一侧为空即整体丢弃', () => {
    expect(assembleTaskPacket({ ...BASE, lastQaPair: { question: '上次问题', answer: '  ' } }).lastQaPair)
      .toBeUndefined();
    expect(assembleTaskPacket({ ...BASE, lastQaPair: { question: '上次问题', answer: '上次答案' } }).lastQaPair)
      .toEqual({ question: '上次问题', answer: '上次答案' });
  });

  it('上一轮答案过长时截断，不把全文塞进每一轮前缀', () => {
    const long = '答'.repeat(2000);
    const packet = assembleTaskPacket({ ...BASE, lastQaPair: { question: 'q', answer: long } });
    expect(packet.lastQaPair?.answer.length).toBe(1200);
  });
});

describe('buildAgentSystemPrompt', () => {
  it('单书写书名与作者，工具列表含联网工具，无软偏好行', () => {
    const prompt = buildAgentSystemPrompt(
      assembleTaskPacket({
        ...BASE,
        environment: { kind: 'reader', bookTitle: '活着', bookId: 'b1', author: '余华' },
      }),
      { currentDateLine: '2026-08-11（周二）', softBookPreference: false },
    );
    expect(prompt).toContain('2026-08-11（周二）');
    expect(prompt).toContain('- 《活着》（余华） · id:b1');
    expect(prompt).toContain('search_web');
    expect(prompt).toContain('[[cite:src_N]]');
    expect(prompt).not.toContain('福贵最后剩下了什么？');
    expect(prompt).not.toContain('优先在书内检索');
    expect(prompt).not.toContain('{{');
  });

  // 主题情境列的是主题成员书：书目段的每一行都要带真 id，模型照抄就能调 search_book
  it('主题成员书逐本列出真实 bookId 供模型定向', () => {
    const packet = assembleTaskPacket({
      ...BASE,
      books: [{ bookId: 'b1', title: '活着' }, { bookId: 'b2', title: '许三观卖血记' }],
      environment: {
        kind: 'workspace',
        topicName: '苦难叙事',
        topicBookCount: 2,
        topicBookIds: ['b1', 'b2'],
      },
      retrievalGrant: { allowedBookIds: ['b1', 'b2'],
      preferredBookIds: ['b1', 'b2'], webAllowed: true },
    });
    const prompt = buildAgentSystemPrompt(packet, { currentDateLine: 'D', softBookPreference: false });
    expect(prompt).toContain('- 《活着》 · id:b1');
    expect(prompt).toContain('- 《许三观卖血记》 · id:b2');
  });

  it('软偏好 book_only 才附加优先书内一行；硬政策 book_only 不附加（工具已被裁掉）', () => {
    const soft = buildAgentSystemPrompt(assembleTaskPacket(BASE), {
      currentDateLine: 'D',
      softBookPreference: true,
    });
    expect(soft).toContain('优先在书内检索');

    const hard = buildAgentSystemPrompt(
      assembleTaskPacket({ ...BASE, policy: { webAllowed: false } }),
      { currentDateLine: 'D', softBookPreference: true },
    );
    expect(hard).not.toContain('优先在书内检索');
    // 工具清单里没有联网工具即可：「工作方式」段是固定文案，会提到 search_web 这个名字
    expect(hard).not.toContain('- search_web：');
  });

  it('提炼轮才出完整纪律段；opts.outlineSection 替换的是段落内容', () => {
    const outlinePacket = assembleTaskPacket({
      ...BASE,
      outline: {
        topicId: 'p1',
        digest: { topicId: 'p1', outlineVersion: 1, chapters: 0, claims: 0, questions: 0, inbox: 0 },
        extraction: { topicId: 'p1', sourceMessageIds: ['m_1'] },
      },
    });
    const production = buildAgentSystemPrompt(outlinePacket, {
      currentDateLine: 'D',
      softBookPreference: false,
    });
    expect(production).toContain(OUTLINE_WORKFLOW_SECTION.trim());
    expect(production).toContain('哪几个问答（QA）对');
    expect(production).toContain('结构最多四层');
    expect(production).toContain('根据用户的核心问题来定最根节点');
    expect(production).toContain('一定要对材料进行融合');
    expect(production).toContain('本次全部改动一次性交给 submit_canvas_change_plan');
    expect(production).not.toContain('观点是能独立成立的完整判断句');
    // 提炼轮不再另出短句版，两档互斥
    expect(production).not.toContain(OUTLINE_BRIEF_SECTION.trim());

    const overridden = buildAgentSystemPrompt(outlinePacket, {
      currentDateLine: 'D',
      softBookPreference: false,
      outlineSection: '\n提炼纪律（实验版）：能不写就不写。\n',
    });
    expect(overridden).toContain('提炼纪律（实验版）：能不写就不写。');
    expect(overridden).not.toContain('宁可重复，不可错合');
  });

  it('普通轮（有主题、没点提炼入口）只出短句版，完整工作流不常驻', () => {
    const packet = assembleTaskPacket({
      ...BASE,
      outline: {
        topicId: 'p1',
        digest: { topicId: 'p1', outlineVersion: 1, chapters: 0, claims: 0, questions: 0, inbox: 0 },
      },
    });
    const prompt = buildAgentSystemPrompt(packet, { currentDateLine: 'D', softBookPreference: false });
    expect(prompt).toContain(OUTLINE_BRIEF_SECTION.trim());
    expect(prompt).not.toContain(OUTLINE_WORKFLOW_SECTION.trim());
    expect(prompt).not.toContain('哪几个问答（QA）对');
    expect(prompt).not.toContain('结构最多四层');
    // 工具照旧下发：普通轮用户临时要求改大纲，两件工具必须在场
    expect(prompt).toContain('- read_outline：');
    expect(prompt).toContain('- submit_canvas_change_plan：');
    // 生成文章不分档：有主题的轮次都带上它的三条规矩与那一行工具介绍
    expect(prompt).toContain('- write_article：');
    expect(prompt).toContain('生成文章（本轮有研究主题时才适用）');
  });

  it('没有研究主题：生成文章那一段与 write_article 一并缺席', () => {
    const prompt = buildAgentSystemPrompt(
      assembleTaskPacket(BASE), { currentDateLine: 'D', softBookPreference: false },
    );
    expect(prompt).not.toContain('write_article');
    expect(prompt).not.toContain('生成文章（本轮有研究主题时才适用）');
  });

  it('outlineAllowed=false 时两档都缺席，自定义纪律段也不例外（门控不受覆盖影响）', () => {
    const prompt = buildAgentSystemPrompt(assembleTaskPacket(BASE), {
      currentDateLine: 'D',
      softBookPreference: false,
      outlineSection: '提炼纪律（实验版）：能不写就不写。',
    });
    expect(prompt).not.toContain('提炼纪律（实验版）');
    expect(prompt).not.toContain('提炼到大纲');
    expect(prompt).not.toContain('大纲写入');
  });

  it('resolveAgentPrompt 未知占位符原样保留', () => {
    const out = resolveAgentPrompt('{{currentDate}} / {{unknown}}', {
      currentDate: 'D',
      environment: '',
      libraryContext: '',
      bookContext: '',
      toolList: '',
      outlineWorkflow: '',
      sourcePreference: '',
      resolvedQuestion: '',
    });
    expect(out).toBe('D / {{unknown}}');
    expect(AGENT_SYSTEM_PROMPT_TEMPLATE).not.toContain('{{resolvedQuestion}}');
  });
});
