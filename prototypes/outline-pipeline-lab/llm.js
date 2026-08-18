/**
 * llm.js — 模型调用层（真实模式走 /api/chat 代理；Mock 模式返回内置假响应）
 *
 * 请求体约定照抄主仓库 src/services/llm/providers/deepseek.ts：
 * - thinking 用 { type: 'enabled' | 'disabled' } 的对象形状
 * - 思考模式开启后不可再传 temperature（原 lightweightAiService 特判，deepseek.ts 沿用）
 * - 同理 response_format 也只在关思考时传（cardExtractService 的口径：
 *   "开思考后不可传 temperature / responseFormat"），开思考时改由 prompt 要求 JSON，
 *   前端做宽松解析
 */

import { matchSample, GENERIC_MOCK } from './samples.js';

const MAX_TOKENS = 4096;
const MOCK_DELAY_MS = 420;

/** 按 deepseek.ts 的约定拼请求体 */
export function buildPayload({ model, system, user, thinking }) {
  const body = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    thinking: { type: thinking ? 'enabled' : 'disabled' },
    max_tokens: MAX_TOKENS,
  };
  // 思考模式开启时这两项都不传（DeepSeek 约束），JSON 由 prompt 要求 + 前端宽松解析兜住
  if (!thinking) {
    body.temperature = 0;
    body.response_format = { type: 'json_object' };
  }
  return body;
}

/** 剥掉 markdown 围栏、截取最外层大括号后再 JSON.parse */
export function parseJsonLoose(text) {
  const raw = String(text ?? '').trim();
  if (!raw) throw new Error('模型返回空内容');

  let body = raw;
  const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) body = fence[1].trim();

  try {
    return JSON.parse(body);
  } catch (err) {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(body.slice(start, end + 1));
      } catch (err2) {
        throw new Error(`JSON 解析失败：${err2.message}`);
      }
    }
    throw new Error(`JSON 解析失败：${err.message}`);
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * 统一调用入口。
 * @param {object} args
 *   stage    'extract' | 'locate' | 'merge'
 *   system   system prompt
 *   user     user prompt
 *   settings { apiKey, model, thinking, mock }
 *   mockCtx  { material, findAlias, firstRoot } —— Mock 模式解析 anchor 用
 * @returns {{ ok, raw, reasoning, usage, error, payload, httpStatus, ms }}
 */
export async function callModel({ stage, system, user, settings, mockCtx }) {
  const payload = buildPayload({
    model: settings.model,
    system,
    user,
    thinking: settings.thinking,
  });
  const t0 = performance.now();

  if (settings.mock) {
    await sleep(MOCK_DELAY_MS);
    const sample = matchSample(mockCtx?.material);
    const maker = sample?.mock?.[stage] || GENERIC_MOCK[stage];
    const { content, reasoning } = maker(mockCtx || {});
    return {
      ok: true,
      raw: content,
      reasoning: settings.thinking ? reasoning : '',
      usage: { prompt_tokens: estimateTokens(system + user), completion_tokens: estimateTokens(content), total_tokens: 0 },
      error: null,
      payload,
      httpStatus: 200,
      ms: Math.round(performance.now() - t0),
      mocked: true,
    };
  }

  let res;
  let json;
  try {
    res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: settings.apiKey, payload }),
    });
    const text = await res.text();
    try {
      json = JSON.parse(text);
    } catch {
      json = { error: { message: `上游返回非 JSON：${text.slice(0, 500)}` } };
    }
  } catch (err) {
    return {
      ok: false, raw: '', reasoning: '', usage: null,
      error: `请求发送失败：${err.message}`, payload, httpStatus: 0,
      ms: Math.round(performance.now() - t0),
    };
  }

  const ms = Math.round(performance.now() - t0);
  if (!res.ok) {
    return {
      ok: false, raw: '', reasoning: '', usage: json?.usage ?? null,
      error: `HTTP ${res.status}：${JSON.stringify(json, null, 2)}`,
      payload, httpStatus: res.status, ms,
    };
  }

  const choice = json?.choices?.[0];
  return {
    ok: true,
    raw: choice?.message?.content ?? '',
    reasoning: choice?.message?.reasoning_content ?? '',
    usage: json?.usage ?? null,
    error: choice?.finish_reason === 'length' ? '注意：finish_reason=length，输出被截断' : null,
    payload,
    httpStatus: res.status,
    ms,
  };
}

/** 粗估 token（Mock 模式用于让 Trace 的用量一栏不空着） */
function estimateTokens(text) {
  return Math.round(String(text || '').length / 1.6);
}
