/**
 * evalKernel.ts — 评测台的「完整 agent」内核（`pnpm eval run --kernel full`）。
 *
 * 每遍新建一个不落盘的内置助手会话：提示词、守门、skill、读 wiki 的工具都和用户用到的一样。为了可复现与
 * 和老内核可比：不附「用户在哪」、没有 ask_user（没人能答）、写入按评测台的 dry 规则拦（overrideTool）。
 * 形状对齐 packages/mcp/src/eval/kernel.ts 的 FullKernelFactory（那边按路径加载本文件，见那里的说明）。
 */

import type { DispatchPorts } from '@reading/mcp/dispatch';

import { createWenjiAgent, type ThinkingLevel } from './agent.js';
import { isModelId, modelRef } from './models.js';
import type { ToolOverride } from './tools/tools.js';

interface TraceLike {
  onEvent(event: { type: string }): void;
  readonly turnsStarted: number;
  markAborted(reason: 'max_turns' | 'timeout' | 'error', detail?: string): void;
}

export interface EvalKernelArgs {
  model: { name: string; modelId?: string; reasoning?: 'low' | 'medium' };
  lang: 'zh' | 'en';
  maxTurns: number;
  ports: DispatchPorts;
  wikiRoot: string;
  trace: TraceLike;
  overrideTool: ToolOverride;
}

/** 评测台的思考档 → Pi：不给 = 产品默认 high；low 照旧；medium 落到 high（DeepSeek 没有 medium） */
function thinkingOf(reasoning?: 'low' | 'medium'): ThinkingLevel {
  return reasoning === 'low' ? 'low' : 'high';
}

export async function createEvalKernel(args: EvalKernelArgs) {
  const id = args.model.modelId ?? 'deepseek-flash';
  if (!isModelId(id)) throw new Error(`完整 agent 只接 deepseek-flash / deepseek-v4-pro，收到 ${id}`);
  const thinkingLevel = thinkingOf(args.model.reasoning);
  const agent = await createWenjiAgent({
    ports: args.ports,
    wikiRoot: args.wikiRoot,
    lang: args.lang,
    model: id,
    thinkingLevel,
    session: 'memory',
    userContext: false,
    interactive: false,
    overrideTool: args.overrideTool,
  });
  const { session } = agent;
  session.subscribe(event => {
    args.trace.onEvent(event);
    // 第 maxTurns+1 轮一开始就掐断：最多跑 maxTurns 轮（同老内核）
    if (event.type === 'turn_start' && args.trace.turnsStarted > args.maxTurns) {
      args.trace.markAborted('max_turns', `超过 ${args.maxTurns} 轮`);
      void session.abort();
    }
  });
  return {
    model: { provider: modelRef(id).provider, id, reasoning: thinkingLevel },
    tools: agent.tools.map(name => {
      const tool = session.agent.state.tools.find(t => t.name === name);
      return { name, descriptionChars: tool?.description.length ?? 0, rulesChars: 0 };
    }),
    systemPrompt: session.systemPrompt,
    prompt: (text: string) => session.prompt(text),
    abort: () => void session.abort(),
    errorMessage: () => session.agent.state.errorMessage,
    messages: () => [...session.messages],
    dispose: () => agent.dispose(),
  };
}
