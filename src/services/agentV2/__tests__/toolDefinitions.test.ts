/**
 * toolDefinitions.test.ts — 首轮工具集定义（BEV-369）+ 研究阶段工具集按来源约束过滤（BEV-368 P1-2）
 */
import { describe, it, expect } from 'vitest';
import {
  FIRST_TURN_TOOLS,
  buildBeginResearchToolResult,
  forcedClosureTools,
  researchPhaseTools,
} from '../research/toolDefinitions';
import { DEFAULT_RESEARCH_BUDGET } from '../research/limits';
import { PROBE_SYSTEM_PROMPT } from '../probe/systemPrompt';

function toolNames(tools: object[]): string[] {
  return tools.map(t => (t as { function: { name: string } }).function.name).sort();
}

function queryDescriptionOf(name: string): string {
  const tool = [...FIRST_TURN_TOOLS, ...researchPhaseTools('none')].find(
    t => (t as { function: { name: string } }).function.name === name,
  ) as { function: { parameters: { properties: { query: { description: string } } } } };
  return tool.function.parameters.properties.query.description;
}

function descriptionOf(tools: object[], name: string): string {
  const tool = tools.find(t => (t as { function: { name: string } }).function.name === name);
  return (tool as { function: { description: string } }).function.description;
}

interface ToolSchema {
  function: {
    name: string;
    description: string;
    parameters: { properties: Record<string, unknown>; required?: string[] };
  };
}

const CONSUMED_TOP_LEVEL_FIELDS: Record<string, string[]> = {
  answer_direct: ['answerDraft', 'basis'],
  request_clarification: ['question', 'candidateRefs'],
  report_restricted: [],
  begin_research: ['evidenceGoal', 'complexity', 'resolvedQuestion', 'refs', 'sourceMode', 'answerRequirements', 'assessment'],
  search_books: ['query', 'targetRefs', 'queryLanguage', 'gapId', 'assessment'],
  search_web: ['query', 'freshness', 'topic', 'queryLanguage', 'gapId', 'assessment'],
  read_page: ['alias'],
  submit_answer: ['coverage', 'answerDraft', 'limitations', 'citationQuotes', 'assessment'],
};

function requiredFieldsHaveSchemas(value: unknown): boolean {
  if (!value || typeof value !== 'object') return true;
  const schema = value as { properties?: Record<string, unknown>; required?: unknown; items?: unknown };
  const properties = schema.properties ?? {};
  if (Array.isArray(schema.required)
    && !schema.required.every(field => typeof field === 'string' && field in properties)) return false;
  return Object.values(properties).every(requiredFieldsHaveSchemas)
    && requiredFieldsHaveSchemas(schema.items);
}

describe('FIRST_TURN_TOOLS', () => {
  it('Probe Prompt 使用四段职责结构，并明确不搜索', () => {
    expect(PROBE_SYSTEM_PROMPT).toContain('<background_information>');
    expect(PROBE_SYSTEM_PROMPT).toContain('<instructions>');
    expect(PROBE_SYSTEM_PROMPT).toContain('<tool_guidance>');
    expect(PROBE_SYSTEM_PROMPT).toContain('<output_description>');
    expect(PROBE_SYSTEM_PROMPT).toContain('所有搜索由 Researcher 执行');
  });

  it('恰好注册 4 个路由工具，Probe 不暴露搜索工具', () => {
    const names = FIRST_TURN_TOOLS.map(t => (t as { function: { name: string } }).function.name);
    expect(names).toEqual([
      'answer_direct',
      'request_clarification',
      'report_restricted',
      'begin_research',
    ]);
  });

  it('schema invariant：required 都存在于 properties，且不暴露无消费字段', () => {
    const tools = [...FIRST_TURN_TOOLS, ...researchPhaseTools('none')] as ToolSchema[];
    const unique = new Map(tools.map(tool => [tool.function.name, tool]));
    for (const [name, tool] of unique) {
      const properties = Object.keys(tool.function.parameters.properties);
      expect(requiredFieldsHaveSchemas(tool.function.parameters)).toBe(true);
      expect(properties.sort()).toEqual([...CONSUMED_TOP_LEVEL_FIELDS[name]].sort());
    }
  });

  it('begin_research 定义必填 evidenceGoal；answer_direct 不暴露该字段', () => {
    const tools = FIRST_TURN_TOOLS as ToolSchema[];
    const begin = tools.find(tool => tool.function.name === 'begin_research')!;
    const direct = tools.find(tool => tool.function.name === 'answer_direct')!;
    expect(begin.function.parameters.properties).toHaveProperty('evidenceGoal');
    expect(begin.function.parameters.required).toContain('evidenceGoal');
    expect(direct.function.parameters.properties).not.toHaveProperty('evidenceGoal');
  });

  it('begin_research 定义可选 complexity（不在 required 里）；answer_direct 不暴露该字段', () => {
    const tools = FIRST_TURN_TOOLS as ToolSchema[];
    const begin = tools.find(tool => tool.function.name === 'begin_research')!;
    const direct = tools.find(tool => tool.function.name === 'answer_direct')!;
    expect(begin.function.parameters.properties).toHaveProperty('complexity');
    expect(begin.function.parameters.required).not.toContain('complexity');
    expect(direct.function.parameters.properties).not.toHaveProperty('complexity');
  });

  it('#10：begin_research 只暴露扁平的 refs / sourceMode，不再要模型组装内部协议对象', () => {
    const tools = FIRST_TURN_TOOLS as ToolSchema[];
    const begin = tools.find(tool => tool.function.name === 'begin_research')!;
    const properties = begin.function.parameters.properties;
    expect(properties).toHaveProperty('refs');
    expect(properties).toHaveProperty('sourceMode');
    expect(properties).not.toHaveProperty('resolvedScope');
    expect(properties).not.toHaveProperty('sourceConstraint');
    expect(begin.function.parameters.required)
      .toEqual(['resolvedQuestion', 'refs', 'sourceMode', 'evidenceGoal', 'assessment']);
  });

  it('#10：sourceMode 枚举不含 no_retrieval（禁止检索时应改用 report_restricted）', () => {
    const tools = FIRST_TURN_TOOLS as ToolSchema[];
    const begin = tools.find(tool => tool.function.name === 'begin_research')!;
    const sourceMode = begin.function.parameters.properties.sourceMode as { enum: string[] };
    expect(sourceMode.enum).toEqual(['none', 'book_only', 'web_required']);
  });

  it('#10：search_books 的 targetRefs 必填（空数组=不收窄）；search_web 不暴露 targetRefs', () => {
    const tools = researchPhaseTools('none') as ToolSchema[];
    const books = tools.find(tool => tool.function.name === 'search_books')!;
    expect(books.function.parameters.required).toEqual(['query', 'targetRefs', 'gapId', 'assessment']);
    const targetRefs = books.function.parameters.properties.targetRefs as { description: string };
    expect(targetRefs.description).toContain('不需要进一步限定时传空数组');

    const web = tools.find(tool => tool.function.name === 'search_web')!;
    expect(web.function.parameters.properties).not.toHaveProperty('targetRefs');
    expect(web.function.parameters.required).toEqual(['query', 'gapId', 'assessment']);
    expect(web.function.parameters.properties).toHaveProperty('freshness');
    expect(web.function.parameters.properties).toHaveProperty('topic');
  });

  it('begin_research 的初始 assessment 必填且 schema 只允许 missing/空 aliases/insufficient', () => {
    const begin = (FIRST_TURN_TOOLS as ToolSchema[])
      .find(tool => tool.function.name === 'begin_research')!;
    expect(begin.function.parameters.required).toContain('assessment');
    const assessment = begin.function.parameters.properties.assessment as {
      properties: {
        answerDimensions: { minItems: number; items: { properties: Record<string, { enum?: string[]; maxItems?: number }> } };
        verdict: { enum: string[] };
      };
    };
    expect(assessment.properties.answerDimensions.minItems).toBe(1);
    expect(assessment.properties.answerDimensions.items.properties.status.enum).toEqual(['missing']);
    expect(assessment.properties.answerDimensions.items.properties.supportingAliases.maxItems).toBe(0);
    expect(assessment.properties.verdict.enum).toEqual(['insufficient']);
  });

  it('两个检索工具都要求沿用 Probe 清单且同轮 assessment 一致', () => {
    const tools = researchPhaseTools('none') as ToolSchema[];
    for (const name of ['search_books', 'search_web']) {
      const tool = tools.find(t => t.function.name === name)!;
      const assessment = tool.function.parameters.properties.assessment as { description: string };
      expect(assessment.description).toContain('沿用 Probe');
      expect(assessment.description).toContain('只更新 status 与 supportingAliases');
      expect(assessment.description).toContain('verdict=insufficient');
      expect(assessment.description).toContain('相同的 assessment');
    }
  });

  it('coverage 与 relevance 都不允许 Researcher 重建入口清单', () => {
    const tools = researchPhaseTools('none') as ToolSchema[];
    for (const name of ['search_books', 'search_web']) {
      const tool = tools.find(t => t.function.name === name)!;
      const assessment = tool.function.parameters.properties.assessment as { description: string };
      expect(assessment.description).not.toContain('过渡例外');
      expect(assessment.description).toContain('不得改写维度结构或 necessity');
    }
  });
});

describe('search_books query 参数描述 · 语言对齐（BEV-380）', () => {
  it('要求 query 语言与目标书籍正文语言一致', () => {
    const description = queryDescriptionOf('search_books');
    expect(description).toContain('query 语言必须与目标书籍正文语言一致');
    expect(description).toContain('未标注时使用用户问题语言');
  });
});

describe('search_books query 参数描述 · 自然语义 query 契约（P0-2 → #10）', () => {
  it('要求先写清"当前还缺什么证据"的完整自然短句，定义/原因类保留疑问词', () => {
    const description = queryDescriptionOf('search_books');
    expect(description).toContain('完整自然短句');
    expect(description).toContain('我现在还不知道什么');
    expect(description).toContain('保留疑问词');
    expect(description).toContain('不要机械复述用户问题');
  });

  it('search_books/search_web 均新增参数 queryLanguage（可选）与 gapId（#16：结构必填）', () => {
    const tools = researchPhaseTools('none') as ToolSchema[];
    for (const name of ['search_books', 'search_web']) {
      const tool = tools.find(t => t.function.name === name)!;
      expect(tool.function.parameters.properties).toHaveProperty('queryLanguage');
      expect(tool.function.parameters.properties).toHaveProperty('gapId');
      expect(tool.function.parameters.required ?? []).not.toContain('queryLanguage');
      expect(tool.function.parameters.required ?? []).toContain('gapId');
    }
  });
});

describe('search_books/search_web/submit_answer · Evidence Assessment 参数（P0-3 → #16 结构必填）', () => {
  it('三个工具均新增 assessment 参数，结构含 answerDimensions/verdict', () => {
    const tools = [...FIRST_TURN_TOOLS, ...researchPhaseTools('none')] as ToolSchema[];
    for (const name of ['search_books', 'search_web', 'submit_answer']) {
      const tool = tools.find(t => t.function.name === name)!;
      const assessment = tool.function.parameters.properties.assessment as {
        properties: Record<string, unknown>;
        required: string[];
      };
      expect(assessment).toBeDefined();
      expect(assessment.properties).toHaveProperty('answerDimensions');
      expect(assessment.properties).toHaveProperty('verdict');
      expect(assessment.required).toEqual(['answerDimensions', 'verdict']);
    }
  });

  it('#16：search_books/search_web 的 assessment 结构必填；submit_answer 保持可选（收口轮/系统代提交必须畅通）', () => {
    const tools = [...FIRST_TURN_TOOLS, ...researchPhaseTools('none')] as ToolSchema[];
    for (const name of ['search_books', 'search_web']) {
      const tool = tools.find(t => t.function.name === name)!;
      expect(tool.function.parameters.required ?? []).toContain('assessment');
    }
    const submitAnswer = tools.find(t => t.function.name === 'submit_answer')!;
    expect(submitAnswer.function.parameters.required ?? []).not.toContain('assessment');
  });

  it('搜索 verdict schema 仅允许 insufficient；最终 verdict 仅由 submit_answer 接受完整枚举', () => {
    const tools = [...FIRST_TURN_TOOLS, ...researchPhaseTools('none')] as ToolSchema[];
    for (const name of ['search_books', 'search_web']) {
      const tool = tools.find(t => t.function.name === name)!;
      const assessment = tool.function.parameters.properties.assessment as {
        description: string;
        properties: { verdict: { enum: string[]; description: string } };
      };
      expect(assessment.properties.verdict.enum).toEqual(['insufficient']);
      expect(assessment.description).toContain('调用本工具表示研究继续');
      expect(assessment.properties.verdict.description).toContain('只允许在 submit_answer');
    }

    const submit = tools.find(t => t.function.name === 'submit_answer')!;
    const finalAssessment = submit.function.parameters.properties.assessment as {
      properties: { verdict: { enum: string[] } };
      description: string;
    };
    expect(finalAssessment.properties.verdict.enum).toEqual([
      'sufficient_complete', 'sufficient_partial', 'insufficient',
    ]);
    expect(finalAssessment.description).toContain('最终 Evidence Assessment');
  });
});

describe('search_books/search_web query 参数描述 · 同 gap 同轮并发（#10）', () => {
  it('允许同一缺口同轮多条互不重复的 query 共用 gapId，独立缺口用不同 gapId', () => {
    const books = queryDescriptionOf('search_books');
    expect(books).toContain('同一轮用多条互不重复的 query 并发覆盖并共用 gapId');
    expect(books).toContain('互不重叠的独立缺口使用不同 gapId');
    expect(books).toContain('至多两轮取齐后收口');

    const web = queryDescriptionOf('search_web');
    expect(web).toContain('共用同一个 gapId');
    expect(web).toContain('完全相同或只有无意义措辞变化的 query 不得重复提交');
  });
});

describe('search_books · contextNote 防误引声明（P0-3B，BEV-368 §8.4）', () => {
  it('工具 description 明确 context_note non-citable，禁止据此生成 citationQuotes/事实主张', () => {
    const description = descriptionOf(researchPhaseTools('none'), 'search_books');
    expect(description).toContain('context_note [non-citable]');
    expect(description).toContain('禁止从 context_note 生成');
    expect(description).toContain('citationQuotes');
  });
});

describe('search_web 局部规则归属工具 description', () => {
  it('finance/news 规则与相对时间词禁令由 search_web 自己说明', () => {
    const description = descriptionOf(researchPhaseTools('none'), 'search_web');
    expect(description).toContain('topic=finance');
    expect(description).toContain('股票代码');
    expect(description).toContain('topic=news');
    expect(description).toContain('相对时间词');
    expect(PROBE_SYSTEM_PROMPT).not.toContain('topic=finance');
    expect(PROBE_SYSTEM_PROMPT).not.toContain('股票代码');
  });
});

describe('buildBeginResearchToolResult', () => {
  it('含范围 label、来源约束、两个预算数', () => {
    const text = buildBeginResearchToolResult({
      scopeLabels: ['《大模型推理系统》'],
      sourceConstraint: { mode: 'none' },
      budget: { searchCalls: DEFAULT_RESEARCH_BUDGET.searchCalls, pageReads: DEFAULT_RESEARCH_BUDGET.readCalls },
    });
    expect(text).toContain('《大模型推理系统》');
    expect(text).toContain('来源约束：无');
    expect(text).toContain(`搜索 ${DEFAULT_RESEARCH_BUDGET.searchCalls} 次`);
    expect(text).toContain(`读页 ${DEFAULT_RESEARCH_BUDGET.readCalls} 次`);
  });

  it('scopeLabels 为空 → 不限定', () => {
    const text = buildBeginResearchToolResult({
      scopeLabels: [],
      sourceConstraint: { mode: 'book_only' },
      budget: { searchCalls: 12, pageReads: 6 },
    });
    expect(text).toContain('范围：不限定');
  });
});

describe('researchPhaseTools · 按来源约束过滤（BEV-368 P1-2）', () => {
  it("mode='book_only' → 不含 search_web/read_page，只剩 search_books/submit_answer", () => {
    expect(toolNames(researchPhaseTools('book_only'))).toEqual(['search_books', 'submit_answer']);
  });

  it.each(['none', 'web_required', 'no_retrieval'] as const)("mode=%s → 全集不变", mode => {
    expect(toolNames(researchPhaseTools(mode))).toEqual([
      'read_page', 'search_books', 'search_web', 'submit_answer',
    ]);
  });
});

describe('forcedClosureTools · 强制收口指令与闸门对齐（BEV-377 P0-2）', () => {
  it('只剩 submit_answer 一个工具', () => {
    expect(toolNames(forcedClosureTools())).toEqual(['submit_answer']);
  });

  it('P0-4b：submit_answer description 中性表述——只讲预算耗尽不能再检索，不预设 coverage 必须 partial', () => {
    const description = descriptionOf(forcedClosureTools(), 'submit_answer');
    expect(description).toContain('检索预算已耗尽');
    expect(description).toContain('如实自判 coverage');
    expect(description).not.toContain("必须取 'partial'");
    expect(description).not.toContain('声称 complete 会被系统拒绝');
  });

  it('researchPhaseTools 返回的 submit_answer description 不含强制收口段落', () => {
    const description = descriptionOf(researchPhaseTools('none'), 'submit_answer');
    expect(description).not.toContain('检索预算已耗尽');
    expect(description).not.toContain('如实自判 coverage');
  });

  it('submit_answer description 含超长截断警示（延迟优化第三轮）', () => {
    const description = descriptionOf(forcedClosureTools(), 'submit_answer');
    expect(description).toContain('输出长度上限已收紧');
    expect(description).toContain('务必短语化要点');
  });

  it('无合法证据时不得 submit，由 guard blocked 收口', () => {
    const description = descriptionOf(researchPhaseTools('none'), 'submit_answer');
    expect(description).toContain('完全没有合法可引用证据时不得调用本工具');
    expect(description).toContain('blocked/no_usable_evidence');
    expect(description).not.toContain('改用 coverage=partial');
  });
});
