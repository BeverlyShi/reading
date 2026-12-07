/**
 * llm/toolCallAssembly.ts — 流式 tool_call 分片累积器（纯函数模块，不碰网络/存储）
 *
 * OpenAI 兼容流式协议把一次工具调用拆成多帧 `delta.tool_calls`：
 *   帧1 `{index:0, id:'call_x', function:{name:'search', arguments:''}}`
 *   帧2 `{index:0, function:{arguments:'{"que'}}`  帧3 `{index:0, function:{arguments:'ry":1}'}}`
 * 即 id / name 只在首片出现、arguments 逐片追加拼成完整 JSON 串；并行调用时不同
 * index 的分片会交错到达。本模块按 index 归槽累积，流结束后一次性产出 LlmToolCall[]。
 */

import type { LlmToolCall, ToolCallDelta } from './types.js';

interface Slot {
  id: string;
  name: string;
  args: string;
}

export class ToolCallAssembler {
  private readonly slots = new Map<number, Slot>();

  /** 吃进一帧的分片数组（undefined / 空数组是常态：绝大多数帧不带工具） */
  push(deltas: ToolCallDelta[] | undefined): void {
    if (!deltas || deltas.length === 0) return;
    for (const d of deltas) {
      const index = Number.isFinite(d.index) ? d.index : 0;
      let slot = this.slots.get(index);
      if (!slot) {
        slot = { id: '', name: '', args: '' };
        this.slots.set(index, slot);
      }
      // id / name 首片给全，后续片为空串或缺省，不能覆盖已拿到的值
      if (d.id) slot.id = d.id;
      if (d.name) slot.name = d.name;
      if (d.argumentsDelta) slot.args += d.argumentsDelta;
    }
  }

  /** 是否已收到任何分片（供驱动层「边流边探测」判定本轮是工具轮） */
  get hasAny(): boolean {
    return this.slots.size > 0;
  }

  /**
   * 产出累积结果，按 index 升序（并行调用的稳定顺序）。
   * 无 name 的槽丢弃——拿不到函数名就无从分发，留着只会让下游炸在更远的地方；
   * 无 id 的槽按 index 补一个占位 id，保证 tool 回路的 tool_call_id 配对不缺位。
   */
  finalize(): LlmToolCall[] {
    return [...this.slots.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, slot]) => slot.name !== '')
      .map(([index, slot]) => ({
        id: slot.id || `call_${index}`,
        type: 'function',
        function: { name: slot.name, arguments: slot.args },
      }));
  }
}
