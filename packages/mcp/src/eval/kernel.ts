/**
 * kernel.ts — 评测台的 agent 内核：Pi 的循环 + 七件工具的胶水 + trace 收集。
 *
 * 用 Pi（pi-agent-core）代替 Claude 调同一套分发（dispatch.ts）：工具说明、参数 schema、
 * 返回文字都和 server.ts 给 Claude 的一字不差，评测出的行为才能代表线上。
 *
 * 写入拦截默认开（硬规则）：dry 模式下 manage_feeds / manage_topics / edit_page /
 * write_feed_digest 不调分发，回一句固定文字，trace 照常记下这次调用。读三件永远真跑。
 */

import { Agent, type AgentTool } from '@earendil-works/pi-agent-core';
import { toolDefs, type McpToolDef } from '@reading/core/tools';
import { Type } from 'typebox';

import { execute, type DispatchPorts } from '../dispatch.js';
import { getApiKeyFor, resolveModel, type ModelChoice } from './models.js';
import { createTraceCollector, type AgentEventLike, type TraceCollector } from './trace.js';

/** dry 模式下拦下的写工具 */
export const WRITE_TOOLS: readonly string[] = ['manage_feeds', 'manage_topics', 'edit_page', 'write_feed_digest'];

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
}

export interface ReadingAgent {
  agent: Agent;
  trace: TraceCollector;
  /** 实际用的模型 */
  model: { provider: string; id: string; reasoning?: string };
  /** 交给模型的工具清单（name + 说明字数，进 trace） */
  tools: Array<{ name: string; descriptionChars: number }>;
}

function toAgentTool(def: McpToolDef, ports: DispatchPorts, writeMode: 'dry' | 'real'): AgentTool {
  return {
    name: def.name,
    label: def.name,
    description: def.description,
    parameters: Type.Unsafe<Record<string, unknown>>(def.inputSchema),
    executionMode: 'sequential',
    execute: async (_toolCallId, params) => {
      const args = (params ?? {}) as Record<string, unknown>;
      if (writeMode === 'dry' && WRITE_TOOLS.includes(def.name)) {
        return { content: [{ type: 'text', text: dryRunText(args) }], details: undefined };
      }
      let result: unknown;
      try {
        result = await execute(def.name, args, ports);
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

/** 系统提示词 = 运行信息 + 可选的 --system 文件内容 */
export function buildSystemPrompt(lang: 'zh' | 'en', extra?: string): string {
  const info = runInfoPrompt(lang);
  return extra?.trim() ? `${info}\n\n${extra.trim()}` : info;
}

export function createReadingAgent(opts: ReadingAgentOptions): ReadingAgent {
  const { models, model, provider, id } = resolveModel(opts.model);
  const defs = toolDefs(opts.lang);
  const tools = defs.map(def => toAgentTool(def, opts.ports, opts.writeMode));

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
    tools: defs.map(def => ({ name: def.name, descriptionChars: def.description.length })),
  };
}
