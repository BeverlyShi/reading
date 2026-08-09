/**
 * loopTurn.test.ts — research/loopTurn.ts 单测（BEV-368 P1-1）
 *
 * mock 手法同 probeService 的 attempt/repairMessage 测试：桩 ResearcherCallService 按调用
 * 顺序出牌，不打网络/不打库——callResearcherTurn 本身是纯粹的「调模型 → 归一 → 校验」。
 */
import { describe, it, expect } from 'vitest';
import { callResearcherTurn } from '../research/loopTurn';
import type { ResearcherCallInput, ResearcherCallService } from '../services';

interface ScriptTurn {
  content?: string;
  toolCalls: Array<{ id: string; name: string; args?: Record<string, unknown>; rawArguments?: string }>;
}

function scriptedCallService(scripts: ScriptTurn[]) {
  const capturedCalls: ResearcherCallInput[] = [];
  let index = 0;
  const service: ResearcherCallService = {
    async call(input) {
      capturedCalls.push(input);
      const script = scripts[index];
      if (!script) throw new Error(`scriptedCallService: 第 ${index} 次调用没有预置脚本`);
      index += 1;
      return {
        content: script.content ?? '',
        finishReason: 'tool_calls',
        toolCalls: script.toolCalls.map(t => ({
          id: t.id,
          type: 'function',
          function: { name: t.name, arguments: t.rawArguments ?? JSON.stringify(t.args ?? {}) },
        })),
      };
    },
  };
  return { service, capturedCalls, callCount: () => index };
}

describe('callResearcherTurn · maxTokens 透传（延迟优化第三轮）', () => {
  it('未传 maxTokens → call.call 收到 undefined（默认实现走 RESEARCHER_CALL_MAX_TOKENS）', async () => {
    const { service, capturedCalls } = scriptedCallService([
      { toolCalls: [{ id: 'tu-1', name: 'search_books', args: { query: 'q' } }] },
    ]);
    await callResearcherTurn(service, [], [], undefined, new AbortController().signal);
    expect(capturedCalls[0].maxTokens).toBeUndefined();
  });

  it('传入 maxTokens → 原样透传给 call.call，修复重试沿用同一个值', async () => {
    const { service, capturedCalls } = scriptedCallService([
      { toolCalls: [] }, // 触发修复重试
      { toolCalls: [{ id: 'tu-1', name: 'submit_answer', args: { coverage: 'partial', answerDraft: 'x', limitations: ['缺A'] } }] },
    ]);
    await callResearcherTurn(service, [], [], undefined, new AbortController().signal, undefined, 1500);
    expect(capturedCalls).toHaveLength(2);
    expect(capturedCalls[0].maxTokens).toBe(1500);
    expect(capturedCalls[1].maxTokens).toBe(1500);
  });
});

describe('callResearcherTurn · 坏 JSON 保留为可恢复参数错误', () => {
  it('不触发整轮修复重试，也不静默归一成可执行空对象', async () => {
    const { service, callCount } = scriptedCallService([
      { toolCalls: [{ id: 'tu-1', name: 'search_books', rawArguments: '{"query":' }] },
    ]);
    const turn = await callResearcherTurn(service, [], [], undefined, new AbortController().signal);

    expect(callCount()).toBe(1);
    expect(turn.toolCalls[0]).toMatchObject({ input: {}, argumentError: 'invalid_json' });
  });
});

describe('callResearcherTurn · submit_answer coverage 归一（BEV-368 事故 B）', () => {
  it("coverage='Complete '（大小写+首尾空白）→ 归一后过校验，不触发修复重试", async () => {
    const { service, callCount } = scriptedCallService([
      { toolCalls: [{ id: 'tu-1', name: 'submit_answer', args: { coverage: 'Complete ', answerDraft: '答案 [[cite:src_1]]' } }] },
    ]);
    const turn = await callResearcherTurn(service, [], [], undefined, new AbortController().signal);

    expect(callCount()).toBe(1); // 一次过，没有修复重试
    expect(turn.toolCalls[0].input.coverage).toBe('complete');
  });

  it("coverage=' Partial'（partial 变体）且带 limitations → 同样一次过", async () => {
    const { service, callCount } = scriptedCallService([
      {
        toolCalls: [{
          id: 'tu-1', name: 'submit_answer',
          args: { coverage: ' Partial', answerDraft: 'x', limitations: ['缺A'] },
        }],
      },
    ]);
    const turn = await callResearcherTurn(service, [], [], undefined, new AbortController().signal);

    expect(callCount()).toBe(1);
    expect(turn.toolCalls[0].input.coverage).toBe('partial');
  });

  it('非法 coverage（折叠后仍不合法）→ 仍触发修复重试', async () => {
    const { service, callCount } = scriptedCallService([
      { toolCalls: [{ id: 'tu-1', name: 'submit_answer', args: { coverage: 'done', answerDraft: 'x' } }] },
      { toolCalls: [{ id: 'tu-2', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } }] },
    ]);
    const turn = await callResearcherTurn(service, [], [], undefined, new AbortController().signal);

    expect(callCount()).toBe(2);
    expect(turn.toolCalls[0].input.coverage).toBe('complete');
  });
});

describe('callResearcherTurn · 同轮 toolUseId 唯一（B1-a）', () => {
  it('同轮两条调用 id 相同 → 校验不通过、触发修复重试；重试给出唯一 id 后一次过', async () => {
    const { service, capturedCalls, callCount } = scriptedCallService([
      {
        toolCalls: [
          { id: 'tu-dup', name: 'search_books', args: { query: 'q1' } },
          { id: 'tu-dup', name: 'search_books', args: { query: 'q2' } },
        ],
      },
      {
        toolCalls: [
          { id: 'tu-1', name: 'search_books', args: { query: 'q1' } },
          { id: 'tu-2', name: 'search_books', args: { query: 'q2' } },
        ],
      },
    ]);
    const turn = await callResearcherTurn(service, [], [], undefined, new AbortController().signal);

    expect(callCount()).toBe(2);
    expect(turn.toolCalls.map(c => c.toolUseId)).toEqual(['tu-1', 'tu-2']);
    const repairMsg = capturedCalls[1].messages[capturedCalls[1].messages.length - 1];
    expect(repairMsg?.content).toContain('unique toolUseId');
  });
});

describe('callResearcherTurn · progress update 与实际工具上限', () => {
  const update = { patches: [{ dimensionId: 'd1', supportingAliases: ['src_1'] }] };

  it('允许一次 progress update 加三个实际工具', async () => {
    const { service, callCount } = scriptedCallService([{ toolCalls: [
      { id: 'u1', name: 'update_research_progress', args: update },
      { id: 's1', name: 'search_books', args: { query: 'q1', targetRefs: [], gapId: 'd2' } },
      { id: 's2', name: 'search_web', args: { query: 'q2', gapId: 'd2' } },
      { id: 'r1', name: 'read_page', args: { alias: 'src_2' } },
    ] }]);
    const turn = await callResearcherTurn(service, [], [], undefined, new AbortController().signal);
    expect(callCount()).toBe(1);
    expect(turn.toolCalls).toHaveLength(4);
  });

  it('多个 progress update 触发协议修复重试', async () => {
    const { service, callCount } = scriptedCallService([
      { toolCalls: [
        { id: 'u1', name: 'update_research_progress', args: update },
        { id: 'u2', name: 'update_research_progress', args: update },
      ] },
      { toolCalls: [{ id: 's1', name: 'search_books', args: { query: 'q', targetRefs: [], gapId: 'd1' } }] },
    ]);
    await callResearcherTurn(service, [], [], undefined, new AbortController().signal);
    expect(callCount()).toBe(2);
  });

  it('四个实际工具触发协议修复重试', async () => {
    const { service, callCount } = scriptedCallService([
      { toolCalls: [1, 2, 3, 4].map(index => ({
        id: `s${index}`, name: 'search_books', args: { query: `q${index}`, targetRefs: [], gapId: 'd1' },
      })) },
      { toolCalls: [{ id: 's5', name: 'search_books', args: { query: 'q5', targetRefs: [], gapId: 'd1' } }] },
    ]);
    await callResearcherTurn(service, [], [], undefined, new AbortController().signal);
    expect(callCount()).toBe(2);
  });
});

describe('callResearcherTurn · 修复重试回喂文案（BEV-368 事故 B）', () => {
  it('coverage 非法触发修复重试时，回喂消息包含合法取值说明', async () => {
    const { service, capturedCalls } = scriptedCallService([
      { toolCalls: [{ id: 'tu-1', name: 'submit_answer', args: { coverage: 'done', answerDraft: 'x' } }] },
      { toolCalls: [{ id: 'tu-2', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } }] },
    ]);
    await callResearcherTurn(service, [], [], undefined, new AbortController().signal);

    expect(capturedCalls).toHaveLength(2);
    const repairMsg = capturedCalls[1].messages[capturedCalls[1].messages.length - 1];
    expect(repairMsg?.content).toContain("coverage 只能取 'complete' 或 'partial'");
    expect(repairMsg?.content).toContain('limitations 必须是非空的字符串数组');
  });

  it('partial 缺 limitations 触发修复重试时，回喂消息同样带格式说明', async () => {
    const { service, capturedCalls } = scriptedCallService([
      { toolCalls: [{ id: 'tu-1', name: 'submit_answer', args: { coverage: 'partial', answerDraft: 'x' } }] },
      { toolCalls: [{ id: 'tu-2', name: 'submit_answer', args: { coverage: 'partial', answerDraft: 'x', limitations: ['缺A'] } }] },
    ]);
    await callResearcherTurn(service, [], [], undefined, new AbortController().signal);

    const repairMsg = capturedCalls[1].messages[capturedCalls[1].messages.length - 1];
    expect(repairMsg?.content).toContain("coverage 只能取 'complete' 或 'partial'");
  });

  it('通用违规（零工具调用）→ 回喂消息不含 submit_answer 专属格式说明', async () => {
    const { service, capturedCalls } = scriptedCallService([
      { toolCalls: [] },
      { toolCalls: [{ id: 'tu-1', name: 'submit_answer', args: { coverage: 'complete', answerDraft: 'x' } }] },
    ]);
    await callResearcherTurn(service, [], [], undefined, new AbortController().signal);

    const repairMsg = capturedCalls[1].messages[capturedCalls[1].messages.length - 1];
    expect(repairMsg?.content).not.toContain('submit_answer 参数格式');
  });
});
