// @vitest-environment node
/**
 * llm/__tests__/deepseekAdapter.test.ts — DeepSeek 适配器单测
 *
 * 覆盖范围：
 *   1. buildRequest — 参数组装、named toolChoice 透传
 *   2. 冲突检查 — thinking + required/named toolChoice 互斥，throw Error
 *   3. parseResponse — 响应解析（基础功能回归）
 *   4. parseStreamData — 流式增量解析（正文 / reasoning_content / tool_calls 分片 / usage 帧）
 */

import { describe, it, expect } from 'vitest';
import { deepseekAdapter } from '../providers/deepseek.js';
import type { ChatOptions, LlmMessage } from '../types.js';

const BASE_MODEL = 'deepseek-chat';
const BASE_MESSAGES: LlmMessage[] = [
  { role: 'system', content: '你是助手' },
  { role: 'user', content: '你好' },
];

describe('deepseekAdapter.buildRequest', () => {
  it('string toolChoice (auto/none/required) 正确透传', () => {
    const req = deepseekAdapter.buildRequest(BASE_MODEL, BASE_MESSAGES, {
      toolChoice: 'required',
    }, false, 'sk-test');
    const body = JSON.parse(req.body) as Record<string, unknown>;
    expect(body.tool_choice).toBe('required');
  });

  it('named toolChoice 对象形式正确透传', () => {
    const namedChoice = { type: 'function' as const, function: { name: 'search_books' } };
    const req = deepseekAdapter.buildRequest(BASE_MODEL, BASE_MESSAGES, {
      toolChoice: namedChoice,
    }, false, 'sk-test');
    const body = JSON.parse(req.body) as Record<string, unknown>;
    expect(body.tool_choice).toEqual(namedChoice);
  });

  it('thinking 模式与 string toolChoice (auto/none) 兼容', () => {
    // thinking=true + toolChoice='auto' 应该成功
    const req1 = deepseekAdapter.buildRequest(BASE_MODEL, BASE_MESSAGES, {
      thinking: true,
      toolChoice: 'auto',
    }, false, 'sk-test');
    const body1 = JSON.parse(req1.body) as Record<string, unknown>;
    expect(body1.thinking).toEqual({ type: 'enabled' });
    expect(body1.tool_choice).toBe('auto');

    // thinking=true + toolChoice='none' 应该成功
    const req2 = deepseekAdapter.buildRequest(BASE_MODEL, BASE_MESSAGES, {
      thinking: true,
      toolChoice: 'none',
    }, false, 'sk-test');
    const body2 = JSON.parse(req2.body) as Record<string, unknown>;
    expect(body2.thinking).toEqual({ type: 'enabled' });
    expect(body2.tool_choice).toBe('none');
  });

  it('thinking=true + toolChoice=required 冲突 → throw Error', () => {
    const opts: ChatOptions = {
      thinking: true,
      toolChoice: 'required',
    };
    expect(() => {
      deepseekAdapter.buildRequest(BASE_MODEL, BASE_MESSAGES, opts, false, 'sk-test');
    }).toThrowError(/thinking.*强制.*tool_choice/);
  });

  it('thinking=true + named toolChoice 冲突 → throw Error', () => {
    const opts: ChatOptions = {
      thinking: true,
      toolChoice: { type: 'function', function: { name: 'search_books' } },
    };
    expect(() => {
      deepseekAdapter.buildRequest(BASE_MODEL, BASE_MESSAGES, opts, false, 'sk-test');
    }).toThrowError(/thinking.*强制.*tool_choice/);
  });

  it('thinking=false + toolChoice=required 兼容', () => {
    const req = deepseekAdapter.buildRequest(BASE_MODEL, BASE_MESSAGES, {
      thinking: false,
      toolChoice: 'required',
    }, false, 'sk-test');
    const body = JSON.parse(req.body) as Record<string, unknown>;
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.tool_choice).toBe('required');
  });

  it('temperature 在 thinking=false 时正确传入', () => {
    const req = deepseekAdapter.buildRequest(BASE_MODEL, BASE_MESSAGES, {
      thinking: false,
      temperature: 0.5,
    }, false, 'sk-test');
    const body = JSON.parse(req.body) as Record<string, unknown>;
    expect(body.temperature).toBe(0.5);
  });

  it('temperature 在 thinking=true 时被排除（DeepSeek 约束）', () => {
    const req = deepseekAdapter.buildRequest(BASE_MODEL, BASE_MESSAGES, {
      thinking: true,
      temperature: 0.5,
    }, false, 'sk-test');
    const body = JSON.parse(req.body) as Record<string, unknown>;
    expect(body.temperature).toBeUndefined();
  });

  it('stream=true 时包含 stream_options.include_usage', () => {
    const req = deepseekAdapter.buildRequest(BASE_MODEL, BASE_MESSAGES, {}, true, 'sk-test');
    const body = JSON.parse(req.body) as Record<string, unknown>;
    expect(body.stream).toBe(true);
    expect((body.stream_options as Record<string, unknown>)?.include_usage).toBe(true);
  });
});

describe('deepseekAdapter.parseResponse', () => {
  it('正常响应解析', () => {
    const json = {
      choices: [{
        finish_reason: 'stop',
        message: { content: '你好，我是助手' },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    };
    const result = deepseekAdapter.parseResponse(json);
    expect(result.content).toBe('你好，我是助手');
    expect(result.finishReason).toBe('stop');
    expect(result.usage?.totalTokens).toBe(15);
  });

  it('tool_calls 响应解析', () => {
    const json = {
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          content: null,
          tool_calls: [{
            id: 'call_123',
            type: 'function',
            function: { name: 'search_books', arguments: '{"query":"test"}' },
          }],
        },
      }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
    };
    const result = deepseekAdapter.parseResponse(json);
    expect(result.finishReason).toBe('tool_calls');
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls?.[0].function.name).toBe('search_books');
    expect(result.usage?.totalTokens).toBe(30);
  });

  it('无 usage 时返回 undefined', () => {
    const json = {
      choices: [{
        finish_reason: 'stop',
        message: { content: '测试' },
      }],
    };
    const result = deepseekAdapter.parseResponse(json);
    expect(result.usage).toBeUndefined();
  });
});

describe('deepseekAdapter.parseStreamData', () => {
  const parse = (obj: unknown) => deepseekAdapter.parseStreamData(JSON.stringify(obj));

  it('正文增量解析，且不误报 tool_call/reasoning 字段', () => {
    const delta = parse({ choices: [{ delta: { content: '你好' } }] });
    expect(delta?.contentDelta).toBe('你好');
    expect(delta?.reasoningDelta).toBeUndefined();
    expect(delta?.toolCallDeltas).toBeUndefined();
  });

  it('reasoning_content 增量透传', () => {
    const delta = parse({ choices: [{ delta: { content: null, reasoning_content: '先想一下' } }] });
    expect(delta?.reasoningDelta).toBe('先想一下');
    expect(delta?.contentDelta).toBeUndefined();
  });

  it('tool_calls 首片解析出 index/id/name', () => {
    const delta = parse({
      choices: [{
        delta: {
          content: null,
          tool_calls: [{
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: 'search_books', arguments: '' },
          }],
        },
      }],
    });
    // 首片的 arguments 常为空串，原样透传（累积器对空串是 no-op）
    expect(delta?.toolCallDeltas).toEqual([
      { index: 0, id: 'call_1', name: 'search_books', argumentsDelta: '' },
    ]);
  });

  it('tool_calls 续片只有 arguments 增量', () => {
    const delta = parse({
      choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"q":' } }] } }],
    });
    expect(delta?.toolCallDeltas).toEqual([
      { index: 0, id: undefined, name: undefined, argumentsDelta: '{"q":' },
    ]);
  });

  it('并行 tool_calls：单帧多分片各自带 index', () => {
    const delta = parse({
      choices: [{
        delta: {
          tool_calls: [
            { index: 0, function: { arguments: 'a' } },
            { index: 1, function: { arguments: 'b' } },
          ],
        },
      }],
    });
    expect(delta?.toolCallDeltas?.map(d => d.index)).toEqual([0, 1]);
  });

  it('tool_calls 缺 index 时按 0 兜底', () => {
    const delta = parse({
      choices: [{ delta: { tool_calls: [{ id: 'call_1', function: { name: 'f' } }] } }],
    });
    expect(delta?.toolCallDeltas?.[0].index).toBe(0);
  });

  it('tool_calls 为空数组时不产出分片', () => {
    const delta = parse({ choices: [{ delta: { content: 'x', tool_calls: [] } }] });
    expect(delta?.toolCallDeltas).toBeUndefined();
  });

  it('finish_reason=tool_calls 帧', () => {
    const delta = parse({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
    expect(delta?.finishReason).toBe('tool_calls');
  });

  it('usage 帧（choices 为空）', () => {
    const delta = parse({
      choices: [],
      usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
    });
    expect(delta?.usage?.totalTokens).toBe(7);
    expect(delta?.contentDelta).toBeUndefined();
  });

  it('非 JSON 行返回 null（该行忽略）', () => {
    expect(deepseekAdapter.parseStreamData('not-json')).toBeNull();
  });
});
