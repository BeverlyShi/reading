/**
 * __evals__/researchPromptLab.ts — 研究环 System Prompt 实验台（dev-only）
 *
 * 与 promptLab.ts（探测环）同一套「借生产零件重组一次调用」的手法，但对象换成研究环。
 * 研究环是多轮循环，不能像探测环那样一次跑完就完事——所以这里做的是**单轮定格**：
 * 给定「冻结契约 + 已经跑到第 N 轮的 transcript + 本轮是普通轮还是收口轮」，只问模型
 * 一件事——下一步你要干什么，然后把它的工具调用送进真实闸门看判定。不执行检索、不写库。
 *
 * 之所以单轮就够：assembleMessages 全项目只有一个调用点（research/loopDriver.ts），
 * 每一轮用的都是同一份 RESEARCHER_SYSTEM_PROMPT。轮与轮之间变的只有 transcript 和工具集
 * （收口轮换成 forcedClosureTools + 强制 submit_answer），这两样都在本模块的输入里，
 * 所以「换输入 → 看输出」能覆盖这个 prompt 的全部行为空间。
 *
 * 输入的真实性靠两条守住：
 *  1. tool_result 文本不许手打。结构化字段（status/candidates/budgetRemaining/可用性）由
 *     使用方编辑，文本一律交给生产的 renderSearchToolResult 渲染——手打能造出真实系统
 *     永远不会产出的文本，拿模型对着假输入的反应去调 prompt 是自欺。从真实会话导入的轮次
 *     例外：那些文本本来就是同一个渲染函数产出的，原样保留（mode='raw'）。
 *  2. 闸门判定不另写一套。GateContext 里能从 transcript 派生的一律派生（指纹、已知别名），
 *     resources 走真实 resolveResources 打库，只有预算余量是显式旋钮——那正是使用方要拨的。
 */

import { parseJsonLoose } from '../jsonParse';
import { chatComplete } from '../llm/llmClient';
import type { ChatResult, LlmMessage, LlmToolCall } from '../llm/types';
import {
  AGENT_V2_SCHEMA_VERSION,
  parseAlias,
  type ClosureReason,
  type ResearchSessionV2,
  type SearchToolResult,
  type TaskContract,
  type TranscriptEntry,
  type TranscriptToolCall,
} from '../agentV2/protocol';
import { assembleMessages, renderSearchToolResult } from '../agentV2/research/loopMessages';
import { RESEARCHER_SYSTEM_PROMPT } from '../agentV2/research/researcherPrompt';
import { forcedClosureTools, researchPhaseTools } from '../agentV2/research/toolDefinitions';
import { gateSearchCall, type GateContext } from '../agentV2/research/tools/toolGate';
import { resolveResources, searchableBookIds } from '../agentV2/research/resourceResolver';
import { attemptFingerprint, gapFingerprint } from '../agentV2/research/queryFingerprint';
import { DEFAULT_RESEARCH_BUDGET } from '../agentV2/research/limits';
import { FORCED_CLOSURE_MAX_TOKENS, RESEARCHER_CALL_MAX_TOKENS } from '../agentV2/research/researcherCall';
import { listResearchSessionsV2 } from '../agentV2/persistence/registrySessionStore';
import { countTranscriptTurns, loadTranscript } from '../agentV2/persistence/transcriptStore';

export const RESEARCH_PROMPT_LAB_RESULT_FILE = 'dev-logs/prompt-evals/research-prompt-lab-result.json';

// ── 输入模型 ────────────────────────────────────────────────────────────────

/** 一条 tool_result：导入的真实文本，或由结构化字段经生产渲染函数产出 */
export type ResearchLabToolResult =
  | { mode: 'raw'; toolUseId: string; content: string }
  | { mode: 'structured'; toolUseId: string; result: SearchToolResult };

/** 一个已发生的轮次：assistant 的工具调用 + 每个调用对应的结果 */
export interface ResearchLabTurn {
  text?: string;
  toolCalls: TranscriptToolCall[];
  results: ResearchLabToolResult[];
}

export type ResearchTurnKind = 'normal' | 'closure';

export interface ResearchLabInput {
  contract: TaskContract;
  /** 已发生的轮次，按时间顺序；空数组 = 让模型从 turn 0 起步 */
  turns: ResearchLabTurn[];
  turnKind: ResearchTurnKind;
  /** 仅 turnKind='closure' 有意义：决定 forcedClosureTools 用哪套措辞 */
  closureReason?: ClosureReason;
  /** 本轮进入闸门时的剩余预算——测收口行为的主要旋钮 */
  budgetRemaining: { searchCalls: number; pageReads: number };
}

// ── 结果模型 ────────────────────────────────────────────────────────────────

/** 单个工具调用过闸后的判定，形状与平台展示对齐 */
export interface ResearchLabGateOutcome {
  toolUseId: string;
  tool: string;
  query?: string;
  gapId?: string;
  verdict: 'pass' | 'reject' | 'not_gated';
  /** verdict='reject' 时的拒绝码 */
  code?: string;
  message?: string;
  /** 该调用携带的 assessment 摘要，没带则缺省 */
  assessment?: { dimensionCount: number; requiredMissingCount: number; verdict?: string };
}

export interface ResearchLabArmResult {
  promptKind: 'baseline' | 'candidate';
  promptHash: string;
  toolsHash: string;
  tools: object[];
  content: string;
  toolCalls: LlmToolCall[];
  finishReason: string;
  usage?: ChatResult['usage'];
  model?: string;
  modelLatencyMs: number;
  /** 归一后的工具调用（参数解析失败的保留 argumentError，与生产 loopTurn 同口径） */
  normalizedCalls: TranscriptToolCall[];
  gate: ResearchLabGateOutcome[];
  gateError?: string;
}

export interface ResearchLabConfigResult {
  id: string;
  kind: 'research-config';
  createdAt: string;
  productionPrompt: string;
  productionTools: object[];
  turnKind: ResearchTurnKind;
  /** 组装出的完整消息序列，供平台只读展示「实际发给模型的是什么」 */
  messages?: LlmMessage[];
}

export interface ResearchLabTestResult {
  id: string;
  kind: 'research-test';
  createdAt: string;
  queueMs: number;
  executionMs: number;
  totalMs: number;
  turnKind: ResearchTurnKind;
  /** 本轮之前已有几轮 */
  priorTurns: number;
  inputHash: string;
  messages: LlmMessage[];
  changedToolNames: string[];
  arms: ResearchLabArmResult[];
}

/** 会话选择器用的摘要——平台列表只需要这些，不必把整个 contract 传过去 */
export interface ResearchLabSessionSummary {
  researchSessionId: string;
  taskId: string;
  status: string;
  question: string;
  sourceMode: string;
  turnCount: number;
}

export interface ResearchLabSessionsResult {
  id: string;
  kind: 'research-sessions';
  createdAt: string;
  sessions: ResearchLabSessionSummary[];
}

/** 导入一个真实会话后平台拿到的完整底稿 */
export interface ResearchLabImportResult {
  id: string;
  kind: 'research-import';
  createdAt: string;
  contract: TaskContract;
  turns: ResearchLabTurn[];
}

export type ResearchPromptLabResult =
  | ResearchLabConfigResult
  | ResearchLabTestResult
  | ResearchLabSessionsResult
  | ResearchLabImportResult;

export interface ResearchPromptLabTestParams {
  input: ResearchLabInput;
  candidatePrompt: string;
  candidateTools: object[];
  includeBaseline: boolean;
}

type Complete = (messages: LlmMessage[], tools: object[], forced: boolean) => Promise<ChatResult>;

type FunctionTool = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } };

// ── 工具与哈希 ──────────────────────────────────────────────────────────────

function cloneTools(tools: object[]): object[] {
  return JSON.parse(JSON.stringify(tools)) as object[];
}

function toolName(tool: object): string {
  return (tool as Partial<FunctionTool>).function?.name ?? '';
}

function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 生产工具集：普通轮按来源约束收窄（book_only 不注册 web 工具），收口轮只剩 submit_answer。
 * 平台的候选工具草稿按轮次类型分别维护——两种轮次的工具集合本就不同，混用会对不上。
 */
export function productionToolsFor(input: Pick<ResearchLabInput, 'turnKind' | 'closureReason' | 'contract'>): object[] {
  return input.turnKind === 'closure'
    ? forcedClosureTools(input.closureReason)
    : researchPhaseTools(input.contract.sourceConstraint.mode);
}

export function validateCandidateTools(
  candidateTools: unknown,
  productionTools: object[],
): asserts candidateTools is object[] {
  if (!Array.isArray(candidateTools) || candidateTools.length === 0) {
    throw new Error('候选 Tool Definitions 必须是非空数组');
  }
  const names = candidateTools.map((tool, index) => {
    if (!tool || typeof tool !== 'object' || Array.isArray(tool)) {
      throw new Error(`候选工具 #${index + 1} 必须是对象`);
    }
    const value = tool as Partial<FunctionTool>;
    if (value.type !== 'function' || !value.function || typeof value.function !== 'object') {
      throw new Error(`候选工具 #${index + 1} 必须是 function tool`);
    }
    if (typeof value.function.name !== 'string' || !value.function.name.trim()) {
      throw new Error(`候选工具 #${index + 1} 缺少 function.name`);
    }
    if (typeof value.function.description !== 'string') {
      throw new Error(`候选工具 ${value.function.name} 的 function.description 必须是字符串`);
    }
    if (!value.function.parameters || typeof value.function.parameters !== 'object' || Array.isArray(value.function.parameters)) {
      throw new Error(`候选工具 ${value.function.name} 的 function.parameters 必须是对象`);
    }
    return value.function.name;
  });
  if (new Set(names).size !== names.length) throw new Error('候选工具名称不能重复');

  const productionNames = productionTools.map(toolName).sort();
  if (JSON.stringify([...names].sort()) !== JSON.stringify(productionNames)) {
    throw new Error(`候选工具名称集合必须与该轮次的生产版本一致：${productionNames.join('、')}`);
  }
}

function changedToolNames(candidateTools: object[], productionTools: object[]): string[] {
  const productionByName = new Map(productionTools.map(tool => [toolName(tool), JSON.stringify(tool)]));
  return candidateTools
    .filter(tool => productionByName.get(toolName(tool)) !== JSON.stringify(tool))
    .map(toolName);
}

// ── 输入编译：ResearchLabTurn[] → TranscriptEntry[] ─────────────────────────

/**
 * 结构化结果走生产渲染函数，导入的真实结果原样保留。ordinal 规则与生产 transcript 一致：
 * ordinal=0 是 assistant，1..n 依次是该轮各工具调用的结果（见 protocol/registry.ts）。
 */
export function compileTranscript(turns: ResearchLabTurn[]): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  turns.forEach((turn, turnIndex) => {
    entries.push({
      kind: 'assistant',
      turnIndex,
      ordinal: 0,
      ...(turn.text ? { text: turn.text } : {}),
      toolCalls: turn.toolCalls,
    });
    turn.results.forEach((result, i) => {
      entries.push({
        kind: 'tool_result',
        turnIndex,
        ordinal: i + 1,
        toolUseId: result.toolUseId,
        content: result.mode === 'raw' ? result.content : renderSearchToolResult(result.result),
      });
    });
  });
  return entries;
}

/** 实验台不落库，会话对象只是 assembleMessages 的入参形状——除 contract 外都是占位值 */
function labSession(contract: TaskContract): ResearchSessionV2 {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    researchSessionId: 'research:prompt-lab',
    taskId: 'prompt-lab',
    conversationId: 'prompt-lab',
    status: 'active',
    contract,
    // 占位值：assembleMessages 只读 contract，预算不进消息（模型可见预算已二值化，
    // 见 loopMessages.renderSearchToolResult 头注释 P0-4b）。取生产默认值只为形状合法。
    budgetLimits: { searchCalls: DEFAULT_RESEARCH_BUDGET.searchCalls, pageReads: DEFAULT_RESEARCH_BUDGET.readCalls },
    elapsedMs: 0,
  };
}

// ── 闸门上下文：能派生的一律从输入派生 ──────────────────────────────────────

function targetRefsOf(input: Record<string, unknown>): string[] {
  const raw = input.targetRefs;
  return Array.isArray(raw) ? raw.filter((r): r is string => typeof r === 'string') : [];
}

function queryOf(input: Record<string, unknown>): string {
  return typeof input.query === 'string' ? input.query : '';
}

function gapIdOf(input: Record<string, unknown>): string {
  return typeof input.gapId === 'string' ? input.gapId : '';
}

/**
 * 已发生轮次里每个检索调用留下的指纹。生产里这两个集合来自登记簿（只统计有效尝试，
 * rejected/failed 不算），实验台没有登记簿，改按「该调用有没有拿到一条对应的 tool_result」
 * 近似——被拒的调用在真实 transcript 里同样有 tool_result（status: rejected），所以还要看
 * 结构化结果的 status；raw 结果无法结构化判断，一律计入（宁可多判重也不漏判）。
 */
function derivePriorFingerprints(turns: ResearchLabTurn[]): {
  seen: Set<string>;
  consumedGaps: Map<string, number>;
} {
  const seen = new Set<string>();
  const consumedGaps = new Map<string, number>();
  for (const turn of turns) {
    const byId = new Map(turn.results.map(r => [r.toolUseId, r]));
    for (const call of turn.toolCalls) {
      if (call.tool !== 'search_books' && call.tool !== 'search_web') continue;
      const result = byId.get(call.toolUseId);
      if (result?.mode === 'structured' && (result.result.status === 'rejected' || result.result.status === 'failed')) {
        continue; // 无效尝试不占指纹，与生产 seenEffectiveFingerprints 同口径
      }
      const refs = targetRefsOf(call.input);
      seen.add(attemptFingerprint(call.tool, queryOf(call.input), refs));
      const gapId = gapIdOf(call.input);
      if (gapId) {
        const fp = gapFingerprint(gapId, call.tool, refs);
        consumedGaps.set(fp, (consumedGaps.get(fp) ?? 0) + 1);
      }
    }
  }
  return { seen, consumedGaps };
}

const ALIAS_IN_TEXT = /\bsrc_(\d+)\b/g;

/**
 * 模型此前见过的别名序号。结构化结果直接读 candidates；raw 结果从渲染文本里扫 src_N——
 * 渲染格式固定（见 loopMessages.renderSearchToolResult），扫文本是可靠的。
 */
function deriveKnownAliasOrdinals(turns: ResearchLabTurn[]): Set<number> {
  const ordinals = new Set<number>();
  for (const turn of turns) {
    for (const result of turn.results) {
      if (result.mode === 'structured') {
        for (const candidate of result.result.candidates) {
          const ordinal = parseAlias(candidate.alias);
          if (ordinal !== null) ordinals.add(ordinal);
        }
      } else {
        for (const match of result.content.matchAll(ALIAS_IN_TEXT)) {
          ordinals.add(Number(match[1]));
        }
      }
    }
  }
  return ordinals;
}

function assessmentSummary(input: Record<string, unknown>): ResearchLabGateOutcome['assessment'] {
  const raw = input.assessment;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as { answerDimensions?: unknown; verdict?: unknown };
  const dims = Array.isArray(value.answerDimensions) ? value.answerDimensions : [];
  const requiredMissing = dims.filter(d => {
    const dim = d as { necessity?: unknown; status?: unknown };
    return dim.necessity === 'required' && dim.status === 'missing';
  }).length;
  return {
    dimensionCount: dims.length,
    requiredMissingCount: requiredMissing,
    ...(typeof value.verdict === 'string' ? { verdict: value.verdict } : {}),
  };
}

/**
 * 把本轮候选调用送进真实闸门。resources 走生产 resolveResources（要打库），拿不到就把
 * gateError 回给平台，而不是拿一个空 resources 硬判——空 resources 会让所有 search_books
 * 都因 scope 违规被拒，那是假的判定结果，比没有判定更误导。
 */
async function evaluateGate(
  input: ResearchLabInput,
  calls: TranscriptToolCall[],
): Promise<{ outcomes: ResearchLabGateOutcome[]; error?: string }> {
  const priorTurns = input.turns.length;
  const scopeTargets = input.contract.resolvedScope.status === 'resolved'
    ? input.contract.resolvedScope.targets
    : [];
  let resources;
  try {
    resources = await resolveResources({ targets: scopeTargets });
  } catch (error) {
    return { outcomes: [], error: `解析研究范围失败：${errorMessage(error)}` };
  }
  const { seen, consumedGaps } = derivePriorFingerprints(input.turns);
  const knownAliasOrdinals = deriveKnownAliasOrdinals(input.turns);
  const searchableIds = searchableBookIds(resources);
  const webAvailable = input.contract.sourceConstraint.mode !== 'book_only';

  // 批内本地累加：同一轮并发的多条调用彼此判重，与 toolExecutor 的 *Local 拷贝同一手法。
  const seenLocal = new Set(seen);
  const consumedLocal = new Map(consumedGaps);
  let remaining = { ...input.budgetRemaining };

  const outcomes: ResearchLabGateOutcome[] = [];
  for (const call of calls) {
    if (call.tool !== 'search_books' && call.tool !== 'search_web') {
      outcomes.push({ toolUseId: call.toolUseId, tool: call.tool, verdict: 'not_gated' });
      continue;
    }
    const ctx: GateContext = {
      contract: input.contract,
      resources,
      searchableIds,
      webAvailable,
      seenFingerprints: seenLocal,
      consumedGapFingerprints: consumedLocal,
      budgetRemaining: remaining,
      knownAliasOrdinals,
      ...(call.argumentError ? { argumentError: call.argumentError } : {}),
      allowEmptyCoverageQuery: priorTurns === 0 && input.contract.evidenceGoal === 'coverage',
      requireAssessment: priorTurns >= 1,
    };
    const verdict = gateSearchCall(call.tool, call.input, ctx);
    const base = {
      toolUseId: call.toolUseId,
      tool: call.tool,
      query: queryOf(call.input),
      ...(gapIdOf(call.input) ? { gapId: gapIdOf(call.input) } : {}),
      ...(assessmentSummary(call.input) ? { assessment: assessmentSummary(call.input) } : {}),
    };
    if (!verdict.ok) {
      outcomes.push({ ...base, verdict: 'reject', code: verdict.code, message: verdict.message });
      continue;
    }
    outcomes.push({ ...base, verdict: 'pass' });
    seenLocal.add(verdict.fingerprint);
    if (verdict.gapFingerprint) {
      consumedLocal.set(verdict.gapFingerprint, (consumedLocal.get(verdict.gapFingerprint) ?? 0) + 1);
    }
    remaining = { ...remaining, searchCalls: Math.max(0, remaining.searchCalls - 1) };
  }
  return { outcomes };
}

// ── 归一化（与 research/loopTurn.ts 同口径，但不做修复重试）─────────────────

function normalizeCalls(calls: LlmToolCall[]): TranscriptToolCall[] {
  return calls.map(call => {
    let input: Record<string, unknown> = {};
    let argumentError: 'invalid_json' | undefined;
    try {
      const parsed = parseJsonLoose<Record<string, unknown>>(call.function.arguments || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed;
      else argumentError = 'invalid_json';
    } catch {
      argumentError = 'invalid_json';
    }
    return {
      toolUseId: call.id,
      tool: call.function.name,
      input,
      ...(argumentError ? { argumentError } : {}),
    };
  });
}

// ── 执行 ────────────────────────────────────────────────────────────────────

async function runArm(
  promptKind: ResearchLabArmResult['promptKind'],
  prompt: string,
  input: ResearchLabInput,
  transcript: TranscriptEntry[],
  tools: object[],
  complete: Complete,
): Promise<ResearchLabArmResult> {
  const messages = assembleMessages(labSession(input.contract), transcript, prompt);
  const forced = input.turnKind === 'closure';
  const startedAt = performance.now();
  const raw = await complete(messages, tools, forced);
  const modelLatencyMs = Math.round(performance.now() - startedAt);
  const normalizedCalls = normalizeCalls(raw.toolCalls ?? []);
  const gate = await evaluateGate(input, normalizedCalls);
  return {
    promptKind,
    promptHash: hashText(prompt),
    toolsHash: hashText(JSON.stringify(tools)),
    tools: cloneTools(tools),
    content: raw.content,
    toolCalls: raw.toolCalls ?? [],
    finishReason: raw.finishReason,
    usage: raw.usage,
    model: raw.model,
    modelLatencyMs,
    normalizedCalls,
    gate: gate.outcomes,
    ...(gate.error ? { gateError: gate.error } : {}),
  };
}

/**
 * 调用参数逐项对齐生产（research/researcherCall.ts defaultCall + loopDriver 的 forced 分支）：
 * temperature 0.2、thinking 恒关、普通轮 maxTokens 4000 / 收口轮 800、收口轮 named toolChoice。
 * 这里刻意不用探测环实验台那套（0.1 / 1600）——实验台要测的就是生产会怎么表现，采样温度和
 * 输出上限对"写多长、敢不敢收口"影响很大，对不上就不是同一件事了。
 */
const defaultComplete: Complete = (messages, tools, forced) => chatComplete('researcher', messages, {
  tools,
  toolChoice: forced ? { type: 'function', function: { name: 'submit_answer' } } : 'required',
  thinking: false,
  temperature: 0.2,
  maxTokens: forced ? FORCED_CLOSURE_MAX_TOKENS : RESEARCHER_CALL_MAX_TOKENS,
});

function assertInput(input: unknown): asserts input is ResearchLabInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('研究环输入必须是对象');
  const value = input as Partial<ResearchLabInput>;
  if (!value.contract || typeof value.contract !== 'object') throw new Error('缺少冻结契约 contract');
  if (!Array.isArray(value.turns)) throw new Error('turns 必须是数组');
  if (value.turnKind !== 'normal' && value.turnKind !== 'closure') throw new Error("turnKind 只能是 'normal' 或 'closure'");
  const budget = value.budgetRemaining;
  if (!budget || typeof budget.searchCalls !== 'number' || typeof budget.pageReads !== 'number') {
    throw new Error('budgetRemaining 必须提供 searchCalls / pageReads 两个数字');
  }
}

export async function runResearchPromptLabTest(
  id: string,
  createdAt: string,
  params: ResearchPromptLabTestParams,
  complete: Complete = defaultComplete,
): Promise<ResearchLabTestResult> {
  if (!params.candidatePrompt.trim()) throw new Error('候选 System Prompt 不能为空');
  assertInput(params.input);
  const productionTools = productionToolsFor(params.input);
  validateCandidateTools(params.candidateTools, productionTools);

  const queueMs = Math.max(0, Date.now() - new Date(createdAt).getTime());
  const startedAt = performance.now();
  const transcript = compileTranscript(params.input.turns);
  const arms: ResearchLabArmResult[] = [];
  if (params.includeBaseline) {
    arms.push(await runArm('baseline', RESEARCHER_SYSTEM_PROMPT, params.input, transcript, cloneTools(productionTools), complete));
  }
  arms.push(await runArm('candidate', params.candidatePrompt, params.input, transcript, cloneTools(params.candidateTools), complete));
  const executionMs = Math.round(performance.now() - startedAt);

  const messages = assembleMessages(labSession(params.input.contract), transcript, params.candidatePrompt);
  return {
    id,
    kind: 'research-test',
    createdAt: new Date().toISOString(),
    queueMs,
    executionMs,
    totalMs: queueMs + executionMs,
    turnKind: params.input.turnKind,
    priorTurns: params.input.turns.length,
    inputHash: hashText(JSON.stringify(transcript)),
    messages,
    changedToolNames: changedToolNames(params.candidateTools, productionTools),
    arms,
  };
}

export function researchPromptLabConfig(id: string, input?: ResearchLabInput): ResearchLabConfigResult {
  const turnKind: ResearchTurnKind = input?.turnKind === 'closure' ? 'closure' : 'normal';
  const productionTools = input
    ? productionToolsFor(input)
    : researchPhaseTools('none');
  return {
    id,
    kind: 'research-config',
    createdAt: new Date().toISOString(),
    productionPrompt: RESEARCHER_SYSTEM_PROMPT,
    productionTools: cloneTools(productionTools),
    turnKind,
    ...(input
      ? { messages: assembleMessages(labSession(input.contract), compileTranscript(input.turns), RESEARCHER_SYSTEM_PROMPT) }
      : {}),
  };
}

// ── 从真实会话导入底稿 ──────────────────────────────────────────────────────

export async function researchPromptLabSessions(id: string, limit = 30): Promise<ResearchLabSessionsResult> {
  const sessions = await listResearchSessionsV2(limit);
  // 轮数走 countTranscriptTurns 的一条 GROUP BY，不逐个 loadTranscript——那会把几十份
  // transcript 全文拉进内存只为数个数，列表页会明显变慢甚至撞上指令超时。
  const turnCounts = await countTranscriptTurns(sessions.map(s => s.researchSessionId));
  const summaries: ResearchLabSessionSummary[] = sessions.map(session => ({
    researchSessionId: session.researchSessionId,
    taskId: session.taskId,
    status: session.status,
    question: session.contract.resolvedQuestion ?? '（未给出）',
    sourceMode: session.contract.sourceConstraint.mode,
    turnCount: turnCounts.get(session.researchSessionId) ?? 0,
  }));
  return { id, kind: 'research-sessions', createdAt: new Date().toISOString(), sessions: summaries };
}

/**
 * 真实 transcript → 实验台底稿。导入的 tool_result 一律 mode='raw'：它们的文本本来就是
 * renderSearchToolResult 产出的，原样保留才叫真实；使用方要改哪一条，在平台上把它切成
 * structured 再编辑结构化字段。
 *
 * upToTurn 是「定格在第几轮之前」——传 2 表示保留 turn 0、1 两轮，让模型去演 turn 2。
 */
export async function researchPromptLabImport(
  id: string,
  researchSessionId: string,
  upToTurn?: number,
): Promise<ResearchLabImportResult> {
  const sessions = await listResearchSessionsV2(200);
  const session = sessions.find(s => s.researchSessionId === researchSessionId);
  if (!session) throw new Error(`找不到研究会话 ${researchSessionId}`);
  const transcript = await loadTranscript(researchSessionId);

  const byTurn = new Map<number, ResearchLabTurn>();
  for (const entry of transcript) {
    if (upToTurn !== undefined && entry.turnIndex >= upToTurn) continue;
    let turn = byTurn.get(entry.turnIndex);
    if (!turn) {
      turn = { toolCalls: [], results: [] };
      byTurn.set(entry.turnIndex, turn);
    }
    if (entry.kind === 'assistant') {
      if (entry.text) turn.text = entry.text;
      turn.toolCalls = entry.toolCalls;
    } else {
      turn.results.push({ mode: 'raw', toolUseId: entry.toolUseId, content: entry.content });
    }
  }
  const turns = [...byTurn.entries()].sort((a, b) => a[0] - b[0]).map(([, turn]) => turn);

  return {
    id,
    kind: 'research-import',
    createdAt: new Date().toISOString(),
    contract: session.contract,
    turns,
  };
}

export async function persistResearchPromptLabResult(result: ResearchPromptLabResult): Promise<void> {
  const { mkdir, writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
  await mkdir('dev-logs/prompt-evals', { baseDir: BaseDirectory.AppData, recursive: true });
  const json = JSON.stringify(result, null, 2);
  await writeTextFile(RESEARCH_PROMPT_LAB_RESULT_FILE, json, { baseDir: BaseDirectory.AppData, create: true });
  if (result.kind === 'research-test') {
    await writeTextFile(`dev-logs/prompt-evals/research-prompt-eval-${result.id}.json`, json, {
      baseDir: BaseDirectory.AppData,
      create: true,
    });
  }
}
