// @vitest-environment node
/**
 * llm/__tests__/toolCallAssembly.test.ts — 流式 tool_call 分片累积器单测
 *
 * 覆盖范围：
 *   1. 单调用逐片拼接 —— id/name 首片给全、arguments 多片追加
 *   2. 并行多调用 —— 不同 index 交错到达
 *   3. 退化输入 —— 无分片、空串 arguments、index 缺省、无 name/id
 */

import { describe, it, expect } from 'vitest';
import { ToolCallAssembler } from '../toolCallAssembly.js';
import type { ToolCallDelta } from '../types.js';

describe('ToolCallAssembler', () => {
  it('无分片时 finalize 返回空数组、hasAny 为 false', () => {
    const a = new ToolCallAssembler();
    a.push(undefined);
    a.push([]);
    expect(a.hasAny).toBe(false);
    expect(a.finalize()).toEqual([]);
  });

  it('单调用：id/name 首片给全，arguments 逐片拼接', () => {
    const a = new ToolCallAssembler();
    a.push([{ index: 0, id: 'call_1', name: 'search_books', argumentsDelta: '' }]);
    a.push([{ index: 0, argumentsDelta: '{"que' }]);
    a.push([{ index: 0, argumentsDelta: 'ry":"卡' }]);
    a.push([{ index: 0, argumentsDelta: '夫卡"}' }]);

    expect(a.hasAny).toBe(true);
    expect(a.finalize()).toEqual([{
      id: 'call_1',
      type: 'function',
      function: { name: 'search_books', arguments: '{"query":"卡夫卡"}' },
    }]);
  });

  it('并行多调用：不同 index 交错到达，各自独立累积', () => {
    const a = new ToolCallAssembler();
    a.push([{ index: 0, id: 'call_a', name: 'search_books', argumentsDelta: '{"q":' }]);
    a.push([{ index: 1, id: 'call_b', name: 'read_chunk', argumentsDelta: '{"id":' }]);
    a.push([{ index: 0, argumentsDelta: '"x"}' }]);
    a.push([{ index: 1, argumentsDelta: '7}' }]);

    const calls = a.finalize();
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      id: 'call_a', type: 'function', function: { name: 'search_books', arguments: '{"q":"x"}' },
    });
    expect(calls[1]).toEqual({
      id: 'call_b', type: 'function', function: { name: 'read_chunk', arguments: '{"id":7}' },
    });
  });

  it('单帧携带多个分片，且结果按 index 升序（乱序到达也稳定）', () => {
    const a = new ToolCallAssembler();
    a.push([
      { index: 2, id: 'call_c', name: 'c', argumentsDelta: '{}' },
      { index: 0, id: 'call_a', name: 'a', argumentsDelta: '{}' },
    ]);
    a.push([{ index: 1, id: 'call_b', name: 'b', argumentsDelta: '{}' }]);

    expect(a.finalize().map(c => c.id)).toEqual(['call_a', 'call_b', 'call_c']);
  });

  it('后续片的空 id/name 不覆盖首片已拿到的值', () => {
    const a = new ToolCallAssembler();
    a.push([{ index: 0, id: 'call_1', name: 'search_books' }]);
    a.push([{ index: 0, id: '', name: '', argumentsDelta: '{}' }]);

    const calls = a.finalize();
    expect(calls[0].id).toBe('call_1');
    expect(calls[0].function.name).toBe('search_books');
  });

  it('index 缺省（非数字）按 0 归槽', () => {
    const a = new ToolCallAssembler();
    a.push([{ index: undefined as unknown as number, id: 'call_1', name: 'f', argumentsDelta: '{"a"' }]);
    a.push([{ index: undefined as unknown as number, argumentsDelta: ':1}' }]);

    expect(a.finalize()).toEqual([{
      id: 'call_1', type: 'function', function: { name: 'f', arguments: '{"a":1}' },
    }]);
  });

  it('从未拿到 name 的槽被丢弃（无从分发）', () => {
    const a = new ToolCallAssembler();
    a.push([{ index: 0, argumentsDelta: '{"orphan":1}' }]);
    expect(a.hasAny).toBe(true);
    expect(a.finalize()).toEqual([]);
  });

  it('缺 id 时按 index 补占位 id（保 tool_call_id 配对不缺位）', () => {
    const a = new ToolCallAssembler();
    a.push([{ index: 3, name: 'f', argumentsDelta: '{}' }]);
    expect(a.finalize()[0].id).toBe('call_3');
  });

  it('arguments 始终缺省时拼出空串（模型发无参调用）', () => {
    const a = new ToolCallAssembler();
    const deltas: ToolCallDelta[] = [{ index: 0, id: 'call_1', name: 'now' }];
    a.push(deltas);
    expect(a.finalize()[0].function.arguments).toBe('');
  });
});
