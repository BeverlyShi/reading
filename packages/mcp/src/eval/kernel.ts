/**
 * kernel.ts — 评测台的 agent 内核：Pi 的循环 + 六件工具的胶水 + trace 收集（带 skill 时多一件 `skill`，见 skills.ts）。
 *
 * 用 Pi（pi-agent-core）代替 Claude 调同一套分发（dispatch.ts）：工具说明、参数 schema、
 * 返回文字都和 server.ts 给 Claude 的一字不差，评测出的行为才能代表线上。
 *
 * 写入拦截默认开（硬规则）：dry 模式下 manage_feeds / manage_topics / manage_files / edit_page（含速递 create）、
 * check_feeds 的 mark，以及内置助手的 import_file 与 write / edit 不调分发，回一句固定文字，trace 照常记下这次调用。
 * 读工具永远真跑；写工具里只读的动作（manage_feeds list）也真跑。
 */

import { Agent, type AgentTool } from '@earendil-works/pi-agent-core';
import { toolDefs, toolDefSources, toolRulesPrompt, type McpToolDefOut, type ToolDefLayout } from '@reading/core/tools';
import { Type } from 'typebox';

import { execute, type DispatchPorts } from '../dispatch.js';
import { getApiKeyFor, resolveModel, type ModelChoice } from './models.js';
import { skillTool, skillsPrompt, type EvalSkill } from './skills.js';
import { createTraceCollector, type AgentEventLike, type TraceCollector } from './trace.js';

/** dry 模式下拦下的写工具 */
export const WRITE_TOOLS: readonly string[] = [
  'manage_feeds', 'manage_topics', 'manage_files', 'edit_page', 'transcribe_media', 'import_file', 'write', 'edit',
];

/** 写工具里只读的动作：dry 模式照常真跑（manage_feeds list 只看目录与已关注的源，不写任何东西） */
const READ_ONLY_ACTIONS: Readonly<Record<string, readonly string[]>> = { manage_feeds: ['list'] };

/** 读工具里会写的动作：dry 模式下也拦（check_feeds mark 标已看 / 删除） */
const WRITE_ACTIONS: Readonly<Record<string, readonly string[]>> = { check_feeds: ['mark'] };

/** dry 模式下这次调用要不要拦 */
export function isInterceptedWrite(tool: string, args: Record<string, unknown>): boolean {
  const writes = WRITE_ACTIONS[tool];
  if (writes) return writes.includes(String(args.action ?? '').trim().toLowerCase());
  if (!WRITE_TOOLS.includes(tool)) return false;
  return !(READ_ONLY_ACTIONS[tool] ?? []).includes(String(args.action ?? ''));
}

/**
 * 评测里永远当 app 没开的工具：get_app_context 读的是用户此刻在 app 里点到哪，本机 app 开着时
 * 结果会随跑批那一刻的界面变，同一道题就不可复现了，所以一律走无头答案（app_running: false）。
 */
export const NO_APP_TOOLS: readonly string[] = ['get_app_context'];

export function dryRunText(args: unknown): string {
  return `评测台：写入已拦截，未真实执行。收到的参数：${JSON.stringify(args)}`;
}

export interface ReadingAgentOptions {
  model: ModelChoice;
  systemPrompt: string;
  lang: 'zh' | 'en';
  ports: DispatchPorts;
  writeMode: 'dry' | 'real';
  maxTurns: number;
  /** 工具说明怎么拼：'mcp'（默认，同 claude.ai 那条路）= summary + rules；'split' = 只发 summary，rules 进系统提示词 */
  layout?: ToolDefLayout;
  /** 插件里的 skill（系统提示里另列，见 buildSystemPrompt）：给了就多一件 `skill` 工具 */
  skills?: readonly EvalSkill[];
}

export interface ReadingAgent {
  agent: Agent;
  trace: TraceCollector;
  /** 实际用的模型 */
  model: { provider: string; id: string; reasoning?: string };
  /**
   * 交给模型的工具清单（进 trace）：descriptionChars 是实际发出的说明字数，rulesChars 是这件的规则层字数
   * （mcp 拼法下含在说明里，split 拼法下在系统提示词里）
   */
  tools: Array<{ name: string; descriptionChars: number; rulesChars: number }>;
}

function toAgentTool(def: McpToolDefOut, ports: DispatchPorts, writeMode: 'dry' | 'real'): AgentTool {
  return {
    name: def.name,
    label: def.name,
    description: def.description,
    parameters: Type.Unsafe<Record<string, unknown>>(def.inputSchema),
    executionMode: 'sequential',
    execute: async (_toolCallId, params) => {
      const args = (params ?? {}) as Record<string, unknown>;
      if (writeMode === 'dry' && isInterceptedWrite(def.name, args)) {
        return { content: [{ type: 'text', text: dryRunText(args) }], details: undefined };
      }
      let result: unknown;
      try {
        const toolPorts = NO_APP_TOOLS.includes(def.name) ? { ...ports, isAppRunning: async () => false } : ports;
        result = await execute(def.name, args, toolPorts);
      } catch (e) {
        // 抛给 Pi，它以 isError 回给模型；非 Error 的异常补成 Error，口径同 server.ts
        throw e instanceof Error ? e : new Error(`调用失败：${String(e)}`);
      }
      return { content: [{ type: 'text', text: JSON.stringify(result) }], details: undefined };
    },
  };
}

/** 运行信息：日期与界面语言，check_feeds 的 today / period 靠它判 */
export function runInfoPrompt(lang: 'zh' | 'en', now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `今天是 ${date}（本机时区 ${zone}）。界面语言：${lang === 'en' ? '英文' : '中文'}。`;
}

/**
 * 系统提示词 = 运行信息 + 可选的 --system 文件内容；split 拼法时运行信息之后再插六件工具的规则层
 * （toolRulesPrompt），工具说明里就只剩参数层；带 skill 时末尾列出可用的 skill（名字 + 一句说明）
 */
export function buildSystemPrompt(
  lang: 'zh' | 'en',
  extra?: string,
  layout: ToolDefLayout = 'mcp',
  skills: readonly EvalSkill[] = [],
): string {
  const parts = [runInfoPrompt(lang)];
  if (layout === 'split') parts.push(toolRulesPrompt(lang));
  if (extra?.trim()) parts.push(extra.trim());
  if (skills.length) parts.push(skillsPrompt(skills, lang));
  return parts.join('\n\n');
}

export function createReadingAgent(opts: ReadingAgentOptions): ReadingAgent {
  const { models, model, provider, id } = resolveModel(opts.model);
  const defs = toolDefs(opts.lang, { layout: opts.layout ?? 'mcp' });
  const rulesChars = new Map(toolDefSources(opts.lang).map(def => [def.name, def.rules.length]));
  const tools = defs.map(def => toAgentTool(def, opts.ports, opts.writeMode));
  const skillDef = opts.skills?.length ? skillTool(opts.skills) : null;
  if (skillDef) tools.push(skillDef);

  const agent = new Agent({
    initialState: {
      systemPrompt: opts.systemPrompt,
      model,
      thinkingLevel: opts.model.reasoning ?? 'off',
      tools,
      messages: [],
    },
    streamFn: models.streamSimple.bind(models),
    getApiKey: getApiKeyFor,
    toolExecution: 'sequential',
  });

  const trace = createTraceCollector();
  agent.subscribe(event => {
    trace.onEvent(event as AgentEventLike);
    // 第 maxTurns+1 轮一开始就掐断：最多跑 maxTurns 轮
    if (event.type === 'turn_start' && trace.turnsStarted > opts.maxTurns) {
      trace.markAborted('max_turns', `超过 ${opts.maxTurns} 轮`);
      agent.abort();
    }
  });

  return {
    agent,
    trace,
    model: opts.model.reasoning ? { provider, id, reasoning: opts.model.reasoning } : { provider, id },
    tools: [
      ...defs.map(def => ({
        name: def.name,
        descriptionChars: def.description.length,
        rulesChars: rulesChars.get(def.name) ?? 0,
      })),
      ...(skillDef ? [{ name: skillDef.name, descriptionChars: skillDef.description.length, rulesChars: 0 }] : []),
    ],
  };
}

// ── 两种内核 ─────────────────────────────────────────────────────────────────
//
// bare（默认）= 上面的 createReadingAgent：只有 Pi 的循环 + 六件工具，系统提示词由评测台拼。
// full = 内置助手本体（packages/agent 的 createWenjiAgent，完整版 Pi）：提示词、守门、skill、读 wiki 的
// 工具都和用户用到的一样，评测测到的就是产品。agent 包依赖本包（复用分发），本包不能反过来声明依赖它，
// 所以按路径动态加载（tsx 直接跑 TS 源码）。

export type KernelName = 'bare' | 'full';

/** 一遍评测里内核要给 runAttempt 的东西（两种内核同一个形状） */
export interface EvalRun {
  trace: TraceCollector;
  model: { provider: string; id: string; reasoning?: string };
  tools: Array<{ name: string; descriptionChars: number; rulesChars: number }>;
  /** 实际发给模型的系统提示词（进 trace） */
  systemPrompt: string;
  /** 跑到停 */
  prompt(text: string): Promise<void>;
  abort(): void;
  /** 模型调用失败时 Pi 不一定抛，错误留在这里 */
  errorMessage(): string | undefined;
  messages(): unknown[];
  dispose(): void;
}

/** 工具调用的替换：dry 模式拦写入、get_app_context 固定当 app 没开（口径同 toAgentTool） */
export type EvalToolOverride = (tool: string, args: Record<string, unknown>) => Promise<unknown> | undefined;

export function evalToolOverride(ports: DispatchPorts, writeMode: 'dry' | 'real'): EvalToolOverride {
  return (tool, args) => {
    if (writeMode === 'dry' && isInterceptedWrite(tool, args)) return Promise.resolve(dryRunText(args));
    if (NO_APP_TOOLS.includes(tool)) return execute(tool, args, { ...ports, isAppRunning: async () => false });
    return undefined;
  };
}

export interface FullKernelArgs {
  model: ModelChoice;
  lang: 'zh' | 'en';
  maxTurns: number;
  ports: DispatchPorts;
  wikiRoot: string;
  trace: TraceCollector;
  overrideTool: EvalToolOverride;
}

export type FullKernelFactory = (args: FullKernelArgs) => Promise<Omit<EvalRun, 'trace'>>;

/** packages/agent/src/evalKernel.ts：本文件在 packages/mcp/src/eval/ */
const FULL_KERNEL_URL = new URL('../../../agent/src/evalKernel.ts', import.meta.url).href;

export async function loadFullKernel(): Promise<FullKernelFactory> {
  const mod = (await import(FULL_KERNEL_URL)) as { createEvalKernel: FullKernelFactory };
  return mod.createEvalKernel;
}

export function bareRun(opts: ReadingAgentOptions): EvalRun {
  const { agent, trace, model, tools } = createReadingAgent(opts);
  return {
    trace,
    model,
    tools,
    systemPrompt: opts.systemPrompt,
    async prompt(text) {
      await agent.prompt(text);
      await agent.waitForIdle();
    },
    abort: () => agent.abort(),
    errorMessage: () => agent.state.errorMessage,
    messages: () => [...agent.state.messages],
    dispose: () => {},
  };
}
