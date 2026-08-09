import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatResult, LlmMessage } from '../../llm/types';
import type { SearchToolResult, TaskContract } from '../../agentV2/protocol';
import { RESEARCHER_SYSTEM_PROMPT } from '../../agentV2/research/researcherPrompt';
import { forcedClosureTools, researchPhaseTools } from '../../agentV2/research/toolDefinitions';
import type { ResearchSessionV2, TranscriptEntry } from '../../agentV2/protocol';
import {
  compileTranscript,
  productionToolsFor,
  researchPromptLabConfig,
  researchPromptLabImport,
  runResearchPromptLabTest,
  validateCandidateTools,
  type ResearchLabInput,
  type ResearchLabTurn,
} from '../researchPromptLab';

const persistence = vi.hoisted(() => ({
  loadResearchSessionV2: vi.fn(),
  loadTranscript: vi.fn(),
}));
// 两个 store 直连 tauri-sql，单测里整个换掉：导入要验的是「拿到行之后怎么拼底稿」。
vi.mock('../../agentV2/persistence/registrySessionStore', () => ({
  loadResearchSessionV2: persistence.loadResearchSessionV2,
}));
vi.mock('../../agentV2/persistence/transcriptStore', () => ({
  loadTranscript: persistence.loadTranscript,
}));

vi.mock('../../agentV2/research/resourceResolver', async importOriginal => {
  const actual = await importOriginal<typeof import('../../agentV2/research/resourceResolver')>();
  return {
    ...actual,
    // 闸门要的 resources 来自打库的生产 resolver；单测里换成固定形状，判定逻辑本身仍走真实 gateSearchCall
    resolveResources: vi.fn(async () => [
      { ref: 'book:b1', label: '忙碌的大脑', kind: 'book' as const, availability: 'available' as const },
    ]),
  };
});

function contract(overrides: Partial<TaskContract> = {}): TaskContract {
  return {
    resolvedQuestion: 'Busy Brain 是什么？',
    resolvedScope: { status: 'resolved', targets: [{ ref: 'book:b1', label: '忙碌的大脑' }] },
    sourceConstraint: { mode: 'book_only' },
    evidenceGoal: 'relevance',
    answerRequirements: [],
    ...overrides,
  } as TaskContract;
}

function structuredResult(toolUseId: string, aliases: string[]): SearchToolResult {
  return {
    toolUseId,
    status: 'ok',
    candidates: aliases.map(alias => ({ alias, snippet: `${alias} 的正文`, citable: true, source: '忙碌的大脑 · 第1章' })),
    budgetRemaining: { searchCalls: 3, pageReads: 6 },
  };
}

function priorTurn(query: string, gapId: string, toolUseId = 'tu-1'): ResearchLabTurn {
  return {
    toolCalls: [{ toolUseId, tool: 'search_books', input: { query, targetRefs: ['book:b1'], gapId } }],
    results: [{ mode: 'structured', toolUseId, result: structuredResult(toolUseId, ['src_1']) }],
  };
}

function input(overrides: Partial<ResearchLabInput> = {}): ResearchLabInput {
  return {
    contract: contract(),
    turns: [],
    turnKind: 'normal',
    budgetRemaining: { searchCalls: 4, pageReads: 6 },
    ...overrides,
  };
}

function searchCall(id: string, query: string, gapId: string): ChatResult['toolCalls'] {
  return [{
    id,
    type: 'function',
    function: {
      name: 'search_books',
      arguments: JSON.stringify({
        query,
        targetRefs: ['book:b1'],
        gapId,
        assessment: {
          answerDimensions: [
            { id: gapId, label: '核心概念', necessity: 'required', status: 'missing', supportingAliases: [] },
            { id: 'd2', label: '次要', necessity: 'optional', status: 'missing', supportingAliases: [] },
          ],
          verdict: 'insufficient',
        },
      }),
    },
  }];
}

function chatResult(toolCalls: ChatResult['toolCalls']): ChatResult {
  return {
    content: '',
    finishReason: 'tool_calls',
    model: 'model-from-provider',
    usage: { promptTokens: 100, completionTokens: 40, totalTokens: 140 },
    toolCalls,
  };
}

describe('researchPromptLab', () => {
  // 阶段 3：普通轮工具面不再含 update_research_progress（canonical 状态由受校验的 Gate 判定
  // 唯一写入）；实验台只是读同一份生产定义，跟随即可。
  it('生产工具集随轮次类型切换：普通轮按来源约束收窄，收口轮只剩 submit_answer', () => {
    const normal = productionToolsFor(input());
    expect(normal).toEqual(researchPhaseTools('book_only'));
    expect(normal.map(t => (t as { function: { name: string } }).function.name))
      .toEqual(['search_books', 'submit_answer']);

    const closure = productionToolsFor(input({ turnKind: 'closure', closureReason: 'sources_exhausted' }));
    expect(closure).toEqual(forcedClosureTools('sources_exhausted'));
    expect(closure).toHaveLength(1);
  });

  it('config 返回生产 Prompt 的深拷贝工具，改动不污染生产定义', () => {
    const result = researchPromptLabConfig('cfg-1', input());
    expect(result.productionPrompt).toBe(RESEARCHER_SYSTEM_PROMPT);
    expect(result.turnKind).toBe('normal');
    const production = researchPhaseTools('book_only');
    expect(result.productionTools).toEqual(production);
    (result.productionTools[0] as { function: { description: string } }).function.description = '已修改';
    expect((researchPhaseTools('book_only')[0] as { function: { description: string } }).function.description)
      .not.toBe('已修改');
  });

  it('结构化结果由生产渲染函数出文本，导入原文原样保留', () => {
    const entries = compileTranscript([
      priorTurn('busy brain 定义', 'core'),
      { toolCalls: [{ toolUseId: 'tu-2', tool: 'search_books', input: {} }], results: [{ mode: 'raw', toolUseId: 'tu-2', content: 'status: empty\n原样文本' }] },
    ]);
    // ordinal 规则与生产 transcript 一致：0=assistant，1..n=各调用结果
    expect(entries.map(e => [e.turnIndex, e.ordinal, e.kind])).toEqual([
      [0, 0, 'assistant'], [0, 1, 'tool_result'],
      [1, 0, 'assistant'], [1, 1, 'tool_result'],
    ]);
    const rendered = entries[1] as { content: string };
    expect(rendered.content).toContain('status: ok');
    expect(rendered.content).toContain('- src_1 [book] 忙碌的大脑 · 第1章: src_1 的正文');
    expect(rendered.content).toContain('searchAvailability: available');
    expect((entries[3] as { content: string }).content).toBe('status: empty\n原样文本');
  });

  it('用同一段输入跑基线与候选，两臂消息前缀只差 system prompt', async () => {
    const candidateTools = JSON.parse(JSON.stringify(researchPhaseTools('book_only'))) as object[];
    const candidateSearch = candidateTools.find(
      tool => (tool as { function: { name: string } }).function.name === 'search_books',
    ) as { function: { description: string } };
    candidateSearch.function.description = '候选工具说明';
    const complete = vi.fn(async (_m: LlmMessage[], _t: object[], _f: boolean) =>
      chatResult(searchCall('c1', '新的检索', 'core')));

    const result = await runResearchPromptLabTest('t-1', new Date().toISOString(), {
      input: input({ turns: [priorTurn('已经搜过的', 'core')] }),
      candidatePrompt: '候选 Prompt',
      candidateTools,
      includeBaseline: true,
    }, complete);

    expect(complete).toHaveBeenCalledTimes(2);
    const [baselineMsgs] = complete.mock.calls[0];
    const [candidateMsgs] = complete.mock.calls[1];
    expect(baselineMsgs[0].content).toBe(RESEARCHER_SYSTEM_PROMPT);
    expect(candidateMsgs[0].content).toBe('候选 Prompt');
    // system 之后逐条相同——换 prompt 不该动到契约摘要和 transcript
    expect(baselineMsgs.slice(1)).toEqual(candidateMsgs.slice(1));
    expect(result.arms.map(a => a.promptKind)).toEqual(['baseline', 'candidate']);
    expect(result.priorTurns).toBe(1);
    expect(result.changedToolNames).toEqual(['search_books']);
  });

  it('收口轮强制 submit_answer，普通轮 required', async () => {
    const complete = vi.fn(async (_m: LlmMessage[], _t: object[], _f: boolean) =>
      chatResult([{ id: 's1', type: 'function', function: { name: 'submit_answer', arguments: JSON.stringify({ answerDraft: '答案 [[cite:src_1]]', coverage: 'partial', limitations: ['预算耗尽'] }) } }]));
    const closureTools = JSON.parse(JSON.stringify(forcedClosureTools('search_budget'))) as object[];

    const result = await runResearchPromptLabTest('t-2', new Date().toISOString(), {
      input: input({ turnKind: 'closure', closureReason: 'search_budget', turns: [priorTurn('q', 'core')], budgetRemaining: { searchCalls: 0, pageReads: 6 } }),
      candidatePrompt: '候选 Prompt',
      candidateTools: closureTools,
      includeBaseline: false,
    }, complete);

    expect(complete.mock.calls[0][2]).toBe(true); // forced
    expect(result.turnKind).toBe('closure');
    // submit_answer 不过检索闸门
    expect(result.arms[0].gate).toEqual([{ toolUseId: 's1', tool: 'submit_answer', verdict: 'not_gated' }]);
  });

  it('把候选调用送进真实闸门：重复 query 判重、预算耗尽拒绝', async () => {
    const complete = vi.fn(async (_m: LlmMessage[], _t: object[], _f: boolean) =>
      chatResult(searchCall('c1', '已经搜过的', 'core')));

    const result = await runResearchPromptLabTest('t-3', new Date().toISOString(), {
      input: input({ turns: [priorTurn('已经搜过的', 'core')] }),
      candidatePrompt: '候选 Prompt',
      candidateTools: JSON.parse(JSON.stringify(researchPhaseTools('book_only'))) as object[],
      includeBaseline: false,
    }, complete);

    const [outcome] = result.arms[0].gate;
    expect(outcome.verdict).toBe('reject');
    expect(outcome.code).toBe('duplicate_query');
    expect(outcome.assessment).toEqual({ dimensionCount: 2, requiredMissingCount: 1, verdict: 'insufficient' });

    // 预算闸排在两道判重之后，所以这里换一个没被消耗过的 gapId，才真的走到预算判定
    const exhausted = await runResearchPromptLabTest('t-4', new Date().toISOString(), {
      input: input({ turns: [priorTurn('别的', 'core')], budgetRemaining: { searchCalls: 0, pageReads: 6 } }),
      candidatePrompt: '候选 Prompt',
      candidateTools: JSON.parse(JSON.stringify(researchPhaseTools('book_only'))) as object[],
      includeBaseline: false,
    }, vi.fn(async () => chatResult(searchCall('c9', '全新的 query', 'fresh_gap'))));
    expect(exhausted.arms[0].gate[0]).toMatchObject({ verdict: 'reject', code: 'budget_exhausted' });
  });

  it('turn 0 不要求 assessment，第 1 轮起结构必填', async () => {
    const noAssessment: ChatResult['toolCalls'] = [{
      id: 'c1', type: 'function',
      function: { name: 'search_books', arguments: JSON.stringify({ query: '种子检索', targetRefs: ['book:b1'] }) },
    }];
    const seed = await runResearchPromptLabTest('t-5', new Date().toISOString(), {
      input: input({ turns: [] }),
      candidatePrompt: '候选 Prompt',
      candidateTools: JSON.parse(JSON.stringify(researchPhaseTools('book_only'))) as object[],
      includeBaseline: false,
    }, vi.fn(async () => chatResult(noAssessment)));
    expect(seed.arms[0].gate[0].verdict).toBe('pass');

    const later = await runResearchPromptLabTest('t-6', new Date().toISOString(), {
      input: input({ turns: [priorTurn('前一轮', 'core')] }),
      candidatePrompt: '候选 Prompt',
      candidateTools: JSON.parse(JSON.stringify(researchPhaseTools('book_only'))) as object[],
      includeBaseline: false,
    }, vi.fn(async () => chatResult(noAssessment)));
    expect(later.arms[0].gate[0]).toMatchObject({ verdict: 'reject', code: 'assessment_required' });
  });

  it('候选工具名称集合必须与该轮次的生产版本一致', () => {
    const production = researchPhaseTools('book_only');
    expect(() => validateCandidateTools([], production)).toThrow('非空数组');
    const renamed = JSON.parse(JSON.stringify(production)) as object[];
    (renamed[0] as { function: { name: string } }).function.name = 'new_tool';
    expect(() => validateCandidateTools(renamed, production)).toThrow('必须与该轮次的生产版本一致');
    // 普通轮的工具集拿去当收口轮的候选 → 名字集合对不上，必须报错
    expect(() => validateCandidateTools(JSON.parse(JSON.stringify(production)), forcedClosureTools()))
      .toThrow('必须与该轮次的生产版本一致');
  });

  it('输入非法时明确报错，不把半残输入送进模型', async () => {
    const complete = vi.fn();
    await expect(runResearchPromptLabTest('t-7', new Date().toISOString(), {
      input: { ...input(), turnKind: 'weird' as unknown as 'normal' },
      candidatePrompt: '候选 Prompt',
      candidateTools: [],
      includeBaseline: false,
    }, complete)).rejects.toThrow('turnKind');
    expect(complete).not.toHaveBeenCalled();
  });
});

describe('researchPromptLabImport', () => {
  function session(): ResearchSessionV2 {
    return {
      researchSessionId: 'research:old',
      taskId: 'task-old',
      conversationId: 'project:p1',
      status: 'answer_pending',
      contract: contract(),
    } as ResearchSessionV2;
  }

  function transcript(): TranscriptEntry[] {
    return [
      { kind: 'assistant', turnIndex: 0, ordinal: 0, text: '先查一下', toolCalls: [{ toolUseId: 'tu-1', tool: 'search_books', input: { query: 'Busy Brain' } }] },
      { kind: 'tool_result', turnIndex: 0, ordinal: 1, toolUseId: 'tu-1', content: '[src_1] 正文一' },
      { kind: 'assistant', turnIndex: 1, ordinal: 0, toolCalls: [{ toolUseId: 'tu-2', tool: 'search_books', input: { query: '成因' } }] },
      { kind: 'tool_result', turnIndex: 1, ordinal: 1, toolUseId: 'tu-2', content: '[src_2] 正文二' },
    ];
  }

  beforeEach(() => {
    persistence.loadResearchSessionV2.mockReset();
    persistence.loadTranscript.mockReset();
  });

  it('按 id 直取会话，导入的 tool_result 一律原样保留', async () => {
    persistence.loadResearchSessionV2.mockResolvedValue(session());
    persistence.loadTranscript.mockResolvedValue(transcript());

    const result = await researchPromptLabImport('cmd-1', 'research:old');

    // 直取而不是在「最近 N 条」里找：翻得再深的老会话也导得进来
    expect(persistence.loadResearchSessionV2).toHaveBeenCalledWith('research:old');
    expect(result.contract.resolvedQuestion).toBe('Busy Brain 是什么？');
    expect(result.turns).toHaveLength(2);
    expect(result.turns[0].text).toBe('先查一下');
    expect(result.turns[0].results).toEqual([{ mode: 'raw', toolUseId: 'tu-1', content: '[src_1] 正文一' }]);
  });

  it('upToTurn 定格在指定轮之前，之后的轮次一概不带', async () => {
    persistence.loadResearchSessionV2.mockResolvedValue(session());
    persistence.loadTranscript.mockResolvedValue(transcript());

    const result = await researchPromptLabImport('cmd-2', 'research:old', 1);

    expect(result.turns).toHaveLength(1);
    expect(result.turns[0].toolCalls[0].toolUseId).toBe('tu-1');
  });

  it('会话不存在时明确报错，不返回空底稿', async () => {
    persistence.loadResearchSessionV2.mockResolvedValue(null);
    await expect(researchPromptLabImport('cmd-3', 'research:missing')).rejects.toThrow('找不到研究会话');
    expect(persistence.loadTranscript).not.toHaveBeenCalled();
  });
});
