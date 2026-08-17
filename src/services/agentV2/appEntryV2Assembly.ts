/**
 * appEntryV2Assembly.ts — 生产环境 agent 驱动器装配（硬切阶段 4）
 *
 * appEntry.ts 只调用本文件导出的工厂，自身不再直接拼装这棵依赖树——工具执行器（书内检索 /
 * 联网搜索 / 读页 + 证据登记）与流式模型调用各自都有一串真实依赖，写进 appEntry.ts 会把
 * 「组装生产 services」的职责边界撑破。
 *
 * 执行核（agent/agentDriver.ts）本身零 IO：真实绑定全在这里，单测一律自己传桩。
 */

import { withLlmTrace } from './traceLlm';
import { createStreamingModelCaller, runAgentLoop } from './agent/agentDriver';
import { AGENT_MODEL_STREAM_CONFIG } from './agent/modelConfig';
import { createToolRuntime, productionToolRuntimeDeps } from './agent/toolRuntime';
import {
  activePromptRunOptions, getActivePromptOverride, recordLastRealRunPrompt,
} from './agent/promptOverride';
import { toolTraceStore } from './persistence';
import type { AgentDriverService } from './services';

/**
 * agent 循环的 LLM trace label。字面量被 eval-platform 前端与 scripts/agent-metrics-core.mjs
 * 的白名单硬编码识别（agent 循环在 trace 里没有专属事件，只能靠 label 归类），改名必须
 * 同步改那两处。
 */
export const AGENT_LOOP_TRACE_LABEL = 'Agent 循环';

export function createProductionAgentDriver(): AgentDriverService {
  const callModelStream = createStreamingModelCaller('agentResearch', AGENT_MODEL_STREAM_CONFIG);
  return {
    run: async input => {
      // 轮次由驱动器推进，执行器现取：round_started 是每轮最先发的事件，工具执行必在其后，
      // 所以这里读到的恒是当前轮。driver 的 round 从 1 起，登记簿的 turn_index 从 0 起。
      let round = 1;
      // read_evidence 只在驱动器压过一轮工具原文之后才下发，而执行器看不见 schema：压缩事件
      // 是这一事实在接线层唯一的信号，未知工具的兜底文案靠它才不会报一件没下发的工具
      let compacted = false;
      const runtime = createToolRuntime(
        {
          researchSessionId: input.packet.researchSessionId,
          currentTurnIndex: () => round - 1,
          searchableBookIds: input.packet.searchableBookIds,
          bookTitles: input.packet.bookTitles,
          // 全量书目：prompt 里的清单是截断过的，find_books 翻的是这一份
          libraryIndex: input.packet.libraryIndex,
          // 政策同时喂给 schema 裁剪与执行拦截：模型幻觉出未下发的联网工具时执行器也拒绝
          policy: input.packet.policy,
          // 导入沙箱：模型编出来的来源在这里被拦掉（import_denied），同 searchableBookIds 的定位
          importGrant: input.packet.importGrant,
          // read_conversation 回查的是本会话自己的消息表，会话 id 只能由接线层给
          conversationId: input.packet.conversationId,
          // 大纲两件工具的作用对象：目标主题由入口冻结，模型自报的一律不采信（topic_mismatch）
          ...(input.packet.outline ? { outlineTopicId: input.packet.outline.topicId } : {}),
          // 写工具按 (taskId, planId) 记账，崩溃重放才认得出「这次写入已经做过了」
          ...(input.packet.taskId ? { taskId: input.packet.taskId } : {}),
        },
        { ...productionToolRuntimeDeps, readEvidenceListed: () => compacted },
      );
      // Lab 面板「设为生效」的实验 prompt（dev-only）：每次运行现读，改完不用重启 app。
      // 没有生效预设时这两个字段都不出现，走生产模板原样
      const activePrompt = getActivePromptOverride();
      return runAgentLoop(input.packet, {
        ...activePromptRunOptions(),
        // 真实链路发出去的那一份留痕，供 Lab 面板只读回看；Lab 沙盒运行不记，不盖真实现场
        onSystemPrompt: text => recordLastRealRunPrompt({
          text,
          at: Date.now(),
          presetName: activePrompt?.presetName ?? null,
        }),
        // streamKey 传研究会话 id：agent 循环每轮重放全部历史上下文，落盘只留新增尾部
        callModelStream: (messages, opts) => withLlmTrace(
          AGENT_LOOP_TRACE_LABEL,
          messages,
          () => callModelStream(messages, opts),
          input.packet.researchSessionId,
        ),
        executeTool: (name, argsJson) => {
          input.onToolStarted(name, argsJson);
          return runtime.executeTool(name, argsJson);
        },
        evidenceList: runtime.evidenceList,
        // 工具原文全量落 Tool Trace 缓存（方案 §4.5）：压缩后的回执靠它才捞得回原文。
        // 写失败由驱动器 catch，那一轮原文照留、不被压缩
        saveToolTrace: entry => toolTraceStore.saveToolTrace({
          ...entry,
          researchSessionId: input.packet.researchSessionId,
        }),
        onEvent: event => {
          if (event.type === 'round_started') round = event.round;
          if (event.type === 'tool_context_compacted') compacted = true;
          input.onEvent(event);
        },
        onAnswerDelta: input.onAnswerDelta,
        softBookPreference: input.softBookPreference,
        signal: input.signal,
      });
    },
  };
}
