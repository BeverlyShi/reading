import { parseJsonLoose } from '../jsonParse';
import { chatComplete } from '../llm/llmClient';
import type { ChatResult, LlmMessage, LlmToolCall } from '../llm/types';
import { normalizeFirstTurn, type ParsedToolCall } from '../agentV2/probe/normalize';
import { buildProbePayload } from '../agentV2/probe/payload';
import { PROBE_SYSTEM_PROMPT } from '../agentV2/probe/systemPrompt';
import type { ProbeContext, ProbeDecision } from '../agentV2/protocol';
import { FIRST_TURN_TOOLS } from '../agentV2/research/toolDefinitions';

export const PROMPT_EVALS_DIR = 'dev-logs/prompt-evals';
export const PROMPT_LAB_RESULT_FILE = `${PROMPT_EVALS_DIR}/prompt-lab-result.json`;

export interface PromptLabTestParams {
  context: ProbeContext;
  candidatePrompt: string;
  candidateTools: object[];
  includeBaseline: boolean;
}

export interface PromptLabArmResult {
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
  decision?: ProbeDecision;
  normalizeError?: string;
}

export interface PromptLabConfigResult {
  id: string;
  kind: 'config';
  createdAt: string;
  productionPrompt: string;
  productionTools: object[];
  userMessage?: string;
}

export interface PromptLabTestResult {
  id: string;
  kind: 'test';
  createdAt: string;
  queueMs: number;
  executionMs: number;
  totalMs: number;
  inputHash: string;
  userMessage: string;
  changedToolNames: string[];
  arms: PromptLabArmResult[];
}

export type PromptLabResult = PromptLabConfigResult | PromptLabTestResult;

type Complete = (messages: LlmMessage[], tools: object[]) => Promise<ChatResult>;

type FunctionTool = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

function cloneTools(tools: object[]): object[] {
  return JSON.parse(JSON.stringify(tools)) as object[];
}

function toolName(tool: object): string {
  return (tool as Partial<FunctionTool>).function?.name ?? '';
}

export function validateCandidateTools(candidateTools: unknown): asserts candidateTools is object[] {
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

  const productionNames = FIRST_TURN_TOOLS.map(toolName).sort();
  const candidateNames = [...names].sort();
  if (JSON.stringify(candidateNames) !== JSON.stringify(productionNames)) {
    throw new Error(`候选工具名称集合必须与生产版本一致：${productionNames.join('、')}`);
  }
}

function changedToolNames(candidateTools: object[]): string[] {
  const productionByName = new Map(FIRST_TURN_TOOLS.map(tool => [toolName(tool), JSON.stringify(tool)]));
  return candidateTools
    .filter(tool => productionByName.get(toolName(tool)) !== JSON.stringify(tool))
    .map(toolName);
}

function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function parseToolCalls(calls: LlmToolCall[]): ParsedToolCall[] {
  return calls.map(call => ({
    toolUseId: call.id,
    name: call.function.name,
    input: parseJsonLoose<Record<string, unknown>>(call.function.arguments || '{}'),
  }));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runArm(
  promptKind: PromptLabArmResult['promptKind'],
  prompt: string,
  context: ProbeContext,
  userMessage: string,
  tools: object[],
  complete: Complete,
): Promise<PromptLabArmResult> {
  const startedAt = performance.now();
  const raw = await complete([
    { role: 'system', content: prompt },
    { role: 'user', content: userMessage },
  ], tools);
  const modelLatencyMs = Math.round(performance.now() - startedAt);
  const result: PromptLabArmResult = {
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
  };
  try {
    result.decision = normalizeFirstTurn({
      toolCalls: parseToolCalls(result.toolCalls),
      context,
    });
  } catch (error) {
    result.normalizeError = errorMessage(error);
  }
  return result;
}

export async function runPromptLabTest(
  id: string,
  createdAt: string,
  params: PromptLabTestParams,
  complete: Complete = (messages, tools) => chatComplete('probe', messages, {
    tools,
    toolChoice: 'required',
    thinking: false,
    temperature: 0.1,
    maxTokens: 1600,
  }),
): Promise<PromptLabTestResult> {
  if (!params.candidatePrompt.trim()) throw new Error('候选 System Prompt 不能为空');
  if (!params.context || typeof params.context !== 'object') throw new Error('ProbeContext 必须是对象');
  validateCandidateTools(params.candidateTools);

  const baselineTools = cloneTools(FIRST_TURN_TOOLS);
  const candidateTools = cloneTools(params.candidateTools);

  const queueMs = Math.max(0, Date.now() - new Date(createdAt).getTime());
  const startedAt = performance.now();
  const userMessage = buildProbePayload(params.context);
  const arms: PromptLabArmResult[] = [];
  if (params.includeBaseline) {
    arms.push(await runArm('baseline', PROBE_SYSTEM_PROMPT, params.context, userMessage, baselineTools, complete));
  }
  arms.push(await runArm('candidate', params.candidatePrompt, params.context, userMessage, candidateTools, complete));
  const executionMs = Math.round(performance.now() - startedAt);

  return {
    id,
    kind: 'test',
    createdAt: new Date().toISOString(),
    queueMs,
    executionMs,
    totalMs: queueMs + executionMs,
    inputHash: hashText(userMessage),
    userMessage,
    changedToolNames: changedToolNames(candidateTools),
    arms,
  };
}

export function promptLabConfig(id: string, context?: ProbeContext): PromptLabConfigResult {
  return {
    id,
    kind: 'config',
    createdAt: new Date().toISOString(),
    productionPrompt: PROBE_SYSTEM_PROMPT,
    productionTools: cloneTools(FIRST_TURN_TOOLS),
    ...(context ? { userMessage: buildProbePayload(context) } : {}),
  };
}

export async function persistPromptLabResult(result: PromptLabResult): Promise<void> {
  const { mkdir, writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
  await mkdir(PROMPT_EVALS_DIR, { baseDir: BaseDirectory.AppData, recursive: true });
  const json = JSON.stringify(result, null, 2);
  await writeTextFile(PROMPT_LAB_RESULT_FILE, json, {
    baseDir: BaseDirectory.AppData,
    create: true,
  });
  if (result.kind === 'test') {
    await writeTextFile(`${PROMPT_EVALS_DIR}/prompt-eval-${result.id}.json`, json, {
      baseDir: BaseDirectory.AppData,
      create: true,
    });
  }
}
