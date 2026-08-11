/**
 * AgentLabPage/labRuntime.ts — 【dev-only】Lab 跑一次生产 agent 循环的装配（纯模块，不依赖 React）
 *
 * Lab 从「平行实现」改成「生产管线的观测壳」：循环、护栏、工具执行、出口校验全部用
 * src/services/agentV2/agent/ 下的生产模块，本文件只做两件事——
 *  1. 把 Lab 面板的输入（问题 / 选中的书 / 政策开关 / 上限）装配成冻结任务包与驱动器依赖；
 *  2. 给工具执行器注入**内存版登记簿**：Lab 是实验台，不往真 DB 写研究会话，但别名分配语义
 *     必须与登记簿一致（同 candidateRef 幂等回原别名，新 candidateRef 取 MAX+1）——否则
 *     Lab 里看到的 src_N 与生产不是一回事，测评结论就不可迁移。
 *
 * 检索 / 联网 / 读页用的是真服务（productionToolRuntimeDeps 的那三项），只有登记簿是桩。
 */

import { createStreamingModelCaller, runAgentLoop, type AgentRunEvent, type AgentRunResult } from '@/services/agentV2/agent/agentDriver';
import { assembleTaskPacket, type AgentBookRef, type FrozenTaskPacket } from '@/services/agentV2/agent/contextAssembly';
import { buildAgentSystemPrompt } from '@/services/agentV2/agent/agentSystemPrompt';
import type { AgentLimits } from '@/services/agentV2/agent/limits';
import { createToolRuntime, productionToolRuntimeDeps, type ToolRuntimeDeps } from '@/services/agentV2/agent/toolRuntime';
import type { AgentEvidence } from '@/services/agentV2/agent/types';
import type { SearchAttemptRecord, SearchCandidateRecord } from '@/services/agentV2/protocol';
import { formatCurrentDateLine } from '@/services/agentV2/currentDate';

export interface LabRegistry {
  /** 本次运行登记过的 attempt（导出 trace 时一并带上，便于对照生产登记簿的写入面） */
  attempts: SearchAttemptRecord[];
  insertAttempt: ToolRuntimeDeps['insertAttempt'];
  registerCandidate: ToolRuntimeDeps['registerCandidate'];
}

/**
 * 内存版登记簿：别名分配复刻 registryStore 的语义——
 * candidate_ref 幂等短路（同一段材料被不同 query 搜回时归回已有 src_N），
 * 新候选取会话内 MAX(alias_ordinal)+1。
 */
export function createLabRegistry(): LabRegistry {
  const attempts: SearchAttemptRecord[] = [];
  const byRef = new Map<string, SearchCandidateRecord>();
  return {
    attempts,
    insertAttempt: async record => {
      attempts.push(record);
      return true;
    },
    registerCandidate: async record => {
      const existing = byRef.get(record.candidateRef);
      if (existing) return existing;
      const created: SearchCandidateRecord = { ...record, aliasOrdinal: byRef.size + 1 };
      byRef.set(record.candidateRef, created);
      return created;
    },
  };
}

export interface LabRunInput {
  question: string;
  books: AgentBookRef[];
  /** 面板开关：关掉即模拟用户显式 book_only（联网工具不进工具列表） */
  webAllowed: boolean;
  /** 面板开关：Probe 推断的软偏好「优先书内」，只改 prompt 措辞 */
  softBookPreference: boolean;
  /** 面板里当前生效的模板（可能已被编辑） */
  promptTemplate: string;
  thinking: boolean;
  limits: AgentLimits;
  onEvent: (event: AgentRunEvent) => void;
  onAnswerDelta: (text: string) => void;
  /** 每次工具执行落地后回吐一次完整证据表，供时间线的证据卡片实时展开 */
  onEvidence: (evidence: AgentEvidence[]) => void;
}

export interface LabRunOutput {
  result: AgentRunResult;
  packet: FrozenTaskPacket;
  /** 本次真正发给模型的 system prompt（面板编辑后的模板解析结果） */
  systemPrompt: string;
  registry: LabRegistry;
}

/** 跑一次生产 agent 循环。抛错原样上抛，由页面显示。 */
export async function runLabAgent(input: LabRunInput): Promise<LabRunOutput> {
  const packet = assembleTaskPacket({
    resolvedQuestion: input.question,
    books: input.books,
    policy: { webAllowed: input.webAllowed },
    // Lab 不建真研究会话：id 只用于工具层派生 actionId / candidateRef，内存登记簿消费
    researchSessionId: `agent-lab:${Date.now()}`,
    conversationId: 'agent-lab',
  });
  const systemPrompt = buildAgentSystemPrompt(packet, {
    currentDateLine: formatCurrentDateLine(),
    softBookPreference: input.softBookPreference,
    template: input.promptTemplate,
  });

  const registry = createLabRegistry();
  // 轮次由驱动器推进，执行器现取（同生产装配 appEntryV2Assembly.ts）
  let round = 1;
  const runtime = createToolRuntime(
    {
      researchSessionId: packet.researchSessionId,
      currentTurnIndex: () => round - 1,
      searchableBookIds: packet.searchableBookIds,
      bookTitles: packet.bookTitles,
      policy: packet.policy,
    },
    {
      ...productionToolRuntimeDeps,
      insertAttempt: registry.insertAttempt,
      registerCandidate: registry.registerCandidate,
    },
  );

  const result = await runAgentLoop(packet, {
    callModelStream: createStreamingModelCaller('agentLab', { thinking: input.thinking }),
    executeTool: async (name, argsJson) => {
      const outcome = await runtime.executeTool(name, argsJson);
      input.onEvidence(runtime.evidenceList());
      return outcome;
    },
    evidenceList: runtime.evidenceList,
    limits: input.limits,
    systemPrompt,
    onEvent: event => {
      if (event.type === 'round_started') round = event.round;
      input.onEvent(event);
    },
    onAnswerDelta: input.onAnswerDelta,
  });

  return { result, packet, systemPrompt, registry };
}
