/**
 * labProductionParity.test.ts — Agent Lab「生产口径」与生产链路的对拍
 *
 * Lab 的全部价值押在一句话上：**开着生产口径时，Lab 里问出来的东西逐字等于用户在生产里问
 * 出来的东西**。这句话靠人肉比对守不住——装配层任何一处漂移（少注入一段记忆、书目形状不同、
 * limits 改了一个数）都只会让 Lab 的测评结论悄悄失真，而不会有任何一处报错。
 *
 * 所以这里对拍四层：
 *  1. 计划：同一组输入喂 buildAgentRunPlan 与 Lab 的生产口径装配入口，冻结包必须相等；
 *  2. 请求（最强）：两侧各跑一次真 runAgentLoop（脚本模型第一轮即终局），第一次模型调用的
 *     messages（含 system prompt 全文）、工具列表、toolChoice 必须完全相等；
 *  3. 依赖：Lab 的工具依赖键集与生产一致，外部 IO 三件同一引用，登记簿三件全部被桩；
 *  4. 常量：默认预设 / limits / thinking / 模型档位四处同源。
 */

import { describe, expect, it } from 'vitest';

import { runAgentLoop } from '../agent/agentDriver';
import { AGENT_SYSTEM_PROMPT_TEMPLATE } from '../agent/agentSystemPrompt';
import { DEFAULT_AGENT_LIMITS } from '../agent/limits';
import { AGENT_MODEL_STREAM_CONFIG } from '../agent/modelConfig';
import { buildAgentRunPlan, type AgentRunPlanInput } from '../agent/runPlan';
import { productionToolRuntimeDeps } from '../agent/toolRuntime';
import { createInMemoryRegistry } from '../testing/inMemoryRegistry';
import { TASK_MODELS } from '../../llm/models';
import type { AgentFocus } from '../protocol';
import {
  DEFAULT_PRESET_NAME,
  getPreset,
} from '@/pages/AgentLabPage/systemPrompt';
import {
  LAB_PRODUCTION_PARITY,
  buildLabFocus,
  buildLabProductionPlan,
  buildLabToolDeps,
  runLabAgent,
} from '@/pages/AgentLabPage/labRuntime';
import { FIXED_DATE_LINE, scriptedModel } from './agentPipelineHarness';

const RESEARCH_SESSION_ID = 'rs_parity';
const CONVERSATION_ID = 'conv_parity';

/** 两侧共用的一组输入：多书 + 上一轮问答对（答案超长，顺带钉住截断口径） */
const BOOKS = [
  { bookId: 'b1', title: '活着', author: '余华' },
  { bookId: 'b2', title: '许三观卖血记', author: '余华' },
];
const LAST_QA_PAIR = { question: '福贵最后剩下了什么？', answer: '答'.repeat(1500) };
const QUESTION = '这两本书的结尾有什么共同点？';

function productionPlanInput(
  mode: AgentRunPlanInput['sourceConstraintMode'] = 'none',
  focus?: AgentFocus,
): AgentRunPlanInput {
  return {
    question: QUESTION,
    books: BOOKS,
    lastQaPair: LAST_QA_PAIR,
    ...(focus ? { focus } : {}),
    // Lab 不跑范围解析（labRuntime.labScopePlan 恒给这一份），生产侧对拍时照抄同一份，
    // 否则比的就不是「装配是否漂移」而是「有没有跑解析」
    taskScope: { topicIds: [], bookIds: [], mode: 'library' },
    retrievalGrant: {
      allowedBookIds: BOOKS.map(book => book.bookId),
      // 与 labRuntime.labScopePlan 同一份：Lab 不跑范围解析，没有取材偏好
      preferredBookIds: [],
      webAllowed: mode !== 'book_only',
    },
    sourceConstraintMode: mode,
    researchSessionId: RESEARCH_SESSION_ID,
    conversationId: CONVERSATION_ID,
  };
}

function labPlanInput(
  mode: AgentRunPlanInput['sourceConstraintMode'] = 'none',
  focus?: AgentFocus,
) {
  return {
    question: QUESTION,
    books: BOOKS,
    lastQaPair: LAST_QA_PAIR,
    ...(focus ? { focus } : {}),
    sourceConstraintMode: mode,
    researchSessionId: RESEARCH_SESSION_ID,
    conversationId: CONVERSATION_ID,
  };
}

describe('计划对拍', () => {
  it('Lab 生产口径装配 === 生产 buildAgentRunPlan', () => {
    const production = buildAgentRunPlan(productionPlanInput());
    const lab = buildLabProductionPlan(labPlanInput());
    expect(lab).toEqual(production);
  });

  it('冻结包的政策 / 取值域 / 上一轮问答对截断都对得上', () => {
    const { packet, softBookPreference } = buildLabProductionPlan(labPlanInput());
    expect(packet.policy).toEqual({
      webAllowed: true, multiBook: true, importAllowed: false, outlineAllowed: false,
      extractionTurn: false,
    });
    expect(packet.searchableBookIds).toEqual(['b1', 'b2']);
    expect(packet.bookTitles).toEqual(new Map([['b1', '活着'], ['b2', '许三观卖血记']]));
    // 组装层按码点截断：问题 400 / 答案 1200
    expect(packet.lastQaPair?.answer).toHaveLength(1200);
    expect(packet.lastQaPair?.question).toBe(LAST_QA_PAIR.question);
    // 范围判断已内化进 system prompt，生产恒 false（Lab 生产口径不许自己另推一套）
    expect(softBookPreference).toBe(false);
  });

  it('reader 环境：焦点由面板构造，环境线索仍由生产的 environmentFromFocus 派生', () => {
    const focus = buildLabFocus({ kind: 'reader', book: BOOKS[0], chapter: '第十一章' });
    const production = buildAgentRunPlan(productionPlanInput('none', focus));
    const lab = buildLabProductionPlan(labPlanInput('none', focus));
    expect(lab).toEqual(production);
    // 作者是从本次书目里回查出来的（焦点只冻结 ref 与标签）——书目不带作者这里就会缺
    expect(lab.packet.environment).toEqual({
      kind: 'reader',
      bookTitle: '活着',
      bookId: BOOKS[0].bookId,
      author: '余华',
      chapter: '第十一章',
    });
  });

  it('workspace 环境：主题名 + 主题书数 + 正打开的书都从焦点派生', () => {
    const focus = buildLabFocus({
      kind: 'workspace',
      topicName: '苦难叙事',
      books: BOOKS,
      openBook: BOOKS[1],
    });
    const production = buildAgentRunPlan(productionPlanInput('none', focus));
    const lab = buildLabProductionPlan(labPlanInput('none', focus));
    expect(lab).toEqual(production);
    expect(lab.packet.environment).toEqual({
      kind: 'workspace',
      topicName: '苦难叙事',
      topicBookCount: 2,
      topicBookTitles: ['活着', '许三观卖血记'],
      topicBookIds: ['b1', 'b2'],
      openBookTitle: '许三观卖血记',
    });
  });

  it('书架页：没有焦点即没有阅读上下文', () => {
    expect(buildLabFocus({ kind: 'bookshelf' })).toBeUndefined();
    expect(buildLabProductionPlan(labPlanInput()).packet.environment).toEqual({ kind: 'bookshelf' });
  });

  it('book_only 在两侧同样裁掉联网工具', () => {
    const production = buildAgentRunPlan(productionPlanInput('book_only'));
    const lab = buildLabProductionPlan(labPlanInput('book_only'));
    expect(lab).toEqual(production);
    expect(lab.packet.policy.webAllowed).toBe(false);
  });
});

describe('请求对拍', () => {
  it('两侧第一次模型调用的 messages / 工具 / toolChoice 完全相等', async () => {
    const script = [{ content: '两本书的结尾都落在「活下去」这件事上。' }];

    const focus = buildLabFocus({ kind: 'reader', book: BOOKS[0], chapter: '第十一章' });

    // 生产侧：同 appEntryV2Assembly 的 runAgentLoop 装配（system prompt 由驱动器自建）
    const productionModel = scriptedModel(script);
    const productionPlan = buildAgentRunPlan(productionPlanInput('none', focus));
    await runAgentLoop(productionPlan.packet, {
      callModelStream: productionModel.callModelStream,
      executeTool: async () => {
        throw new Error('本用例第一轮即终局，不应执行工具');
      },
      evidenceList: () => [],
      softBookPreference: productionPlan.softBookPreference,
      currentDateLine: FIXED_DATE_LINE,
    });

    // Lab 侧：生产口径 + 默认预设（= 生产模板），模型注入同一份脚本
    const labModel = scriptedModel(script);
    const labOutput = await runLabAgent({
      plan: buildLabProductionPlan(labPlanInput('none', focus)),
      promptTemplate: getPreset(DEFAULT_PRESET_NAME)!.template,
      thinking: AGENT_MODEL_STREAM_CONFIG.thinking,
      limits: DEFAULT_AGENT_LIMITS,
      sourceConstraintMode: 'none',
      currentDateLine: FIXED_DATE_LINE,
      callModelStream: labModel.callModelStream,
      onEvent: () => {},
      onAnswerDelta: () => {},
      onEvidence: () => {},
    });

    expect(labModel.calls).toHaveLength(1);
    expect(productionModel.calls).toHaveLength(1);
    expect(labModel.calls[0].messages).toEqual(productionModel.calls[0].messages);
    expect(labModel.calls[0].toolNames).toEqual(productionModel.calls[0].toolNames);
    expect(labModel.calls[0].toolChoice).toBe(productionModel.calls[0].toolChoice);
    // 逐字相等不是「两边都空」的空转：system prompt 全文与记忆轮都在这一组消息里
    const [system, prevQuestion, prevAnswer, current] = labModel.calls[0].messages;
    expect(system.role).toBe('system');
    expect(system.content).toContain(FIXED_DATE_LINE);
    // 环境线索（焦点派生）与全库清单的作者括号都在 prompt 里，逐字相等才有意义
    expect(system.content).toContain('用户当前正在读《活着》（余华），当前章节：第十一章');
    expect(system.content).toContain('- 《活着》（余华） · id:b1');
    expect(prevQuestion).toEqual({ role: 'user', content: LAST_QA_PAIR.question });
    expect(prevAnswer.role).toBe('assistant');
    expect(current).toEqual({ role: 'user', content: QUESTION });
    // 收尾链在 Lab 跑通（soft 模式不碰逐字验真，那颗抛错桩没被触发）
    expect(labOutput.finalize?.finalAnswer.body).toBe(script[0].content);
    expect(labOutput.finalize?.coverage).toBe('complete');
  });

  it('book_only 下两侧看到的工具列表同样不含联网工具', async () => {
    const script = [{ content: '书里没有提到这一点。' }];
    const productionModel = scriptedModel(script);
    const productionPlan = buildAgentRunPlan(productionPlanInput('book_only'));
    await runAgentLoop(productionPlan.packet, {
      callModelStream: productionModel.callModelStream,
      executeTool: async () => {
        throw new Error('本用例第一轮即终局，不应执行工具');
      },
      evidenceList: () => [],
      softBookPreference: productionPlan.softBookPreference,
      currentDateLine: FIXED_DATE_LINE,
    });

    const labModel = scriptedModel(script);
    await runLabAgent({
      plan: buildLabProductionPlan(labPlanInput('book_only')),
      promptTemplate: AGENT_SYSTEM_PROMPT_TEMPLATE,
      thinking: AGENT_MODEL_STREAM_CONFIG.thinking,
      limits: DEFAULT_AGENT_LIMITS,
      sourceConstraintMode: 'book_only',
      currentDateLine: FIXED_DATE_LINE,
      callModelStream: labModel.callModelStream,
      onEvent: () => {},
      onAnswerDelta: () => {},
      onEvidence: () => {},
    });

    expect(labModel.calls[0].toolNames).toEqual(['search_book', 'find_books', 'read_conversation']);
    expect(labModel.calls[0].messages).toEqual(productionModel.calls[0].messages);
  });
});

describe('依赖完整性', () => {
  it('Lab 工具依赖：外部 IO 同一引用，登记簿三件全被桩', () => {
    const registry = createInMemoryRegistry();
    const labDeps = buildLabToolDeps(registry);

    expect(Object.keys(labDeps).sort()).toEqual(Object.keys(productionToolRuntimeDeps).sort());
    expect(labDeps.searchBooks).toBe(productionToolRuntimeDeps.searchBooks);
    expect(labDeps.webSearch).toBe(productionToolRuntimeDeps.webSearch);
    expect(labDeps.readWebpage).toBe(productionToolRuntimeDeps.readWebpage);
    // 三件必须整组替换：漏一件就落回真 SQLite，Lab 会话在库里没有行
    expect(labDeps.insertAttempt).not.toBe(productionToolRuntimeDeps.insertAttempt);
    expect(labDeps.registerCandidate).not.toBe(productionToolRuntimeDeps.registerCandidate);
    expect(labDeps.upgradeCandidateSnapshot).not.toBe(productionToolRuntimeDeps.upgradeCandidateSnapshot);
  });
});

describe('常量同源', () => {
  it('默认预设的模板就是生产模板', () => {
    expect(getPreset(DEFAULT_PRESET_NAME)!.template).toBe(AGENT_SYSTEM_PROMPT_TEMPLATE);
  });

  it('Lab 生产口径锁死的 limits / thinking / 模板就是生产值', () => {
    expect(LAB_PRODUCTION_PARITY.limits).toEqual(DEFAULT_AGENT_LIMITS);
    expect(LAB_PRODUCTION_PARITY.thinking).toBe(AGENT_MODEL_STREAM_CONFIG.thinking);
    expect(LAB_PRODUCTION_PARITY.promptTemplate).toBe(AGENT_SYSTEM_PROMPT_TEMPLATE);
  });

  it('agentLab 与 agentResearch 是同一档模型', () => {
    expect(TASK_MODELS.agentLab).toEqual(TASK_MODELS.agentResearch);
  });
});
