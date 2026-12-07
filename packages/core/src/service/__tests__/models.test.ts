/**
 * 模型网关托管在服务里（任务 11b）：经端口调 models.*，Key 不过边界，流式按批次推片、可取消，用量记在服务。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { validateArgs, type Origin } from '../../api/index.js';
import type { FetchLike } from '../../gateway/http.js';
import type { ProviderInfo } from '../../gateway/providers/index.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient } from '../portClient.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';

const enc = new TextEncoder();
const frame = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
const usageFrame = `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } })}\n\n`;

let dataDir: string;
let svc: KnowledgeService;
let key: string | undefined;
let fetchImpl: FetchLike;
let lastRequest: { url: string; headers: Record<string, string>; body: unknown } | null;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-models-'));
  key = 'sk-test';
  lastRequest = null;
  svc = await startKnowledgeService({
    appVersion: '9.9.9',
    dataDir,
    dbFile: ':memory:',
    models: {
      fetch: (url, init) => {
        lastRequest = { url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
        return fetchImpl(url, init);
      },
      readKey: async (_p: ProviderInfo) => key,
    },
  });
});
afterEach(async () => {
  svc.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

function connect(origin: Origin = 'ui') {
  const [a, b] = memoryEndpointPair();
  svc.server.connect(a, origin);
  const client = createPortApiClient({ origin, connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  return client;
}

const msgs = [{ role: 'user' as const, content: 'hello' }];

/** 每个数组元素是一次网络读到的批次 */
function sseFetch(batches: string[][]): FetchLike {
  return async () =>
    new Response(
      new ReadableStream({
        start(ctrl) {
          for (const b of batches) ctrl.enqueue(enc.encode(b.join('')));
          ctrl.enqueue(enc.encode('data: [DONE]\n\n'));
          ctrl.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );
}

describe('models.*', () => {
  it('complete：Key 在服务里拼进请求，结果回给客户端，用量记在服务', async () => {
    fetchImpl = async () =>
      Response.json({
        choices: [{ message: { content: '你好' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
      });
    const ui = connect();
    const r = await ui.call('models.complete', { task: 'translate', messages: msgs, options: { temperature: 0.2 } });
    expect(r).toMatchObject({ content: '你好', finishReason: 'stop', model: 'deepseek-v4-flash', usage: { totalTokens: 5 } });
    expect(lastRequest?.headers.Authorization).toBe('Bearer sk-test');
    const usage = await ui.call('models.usage', {});
    expect(usage.all).toMatchObject({ calls: 1, totalTokens: 5 });
    expect(usage.byTask.translate.calls).toBe(1);
    expect(usage.recent[0]).toMatchObject({ source: 'task', task: 'translate', ok: true });
  });

  it('stream：按网络批次推片，最终结果是整段', async () => {
    fetchImpl = sseFetch([[frame('你'), frame('好')], [frame('，世界')], [usageFrame]]);
    const ui = connect();
    const chunks: unknown[] = [];
    const r = await ui.call('models.stream', { task: 'transcriptClean', messages: msgs }, { onChunk: (c) => chunks.push(c) });
    expect(r.content).toBe('你好，世界');
    expect(r.usage?.totalTokens).toBe(5);
    expect(chunks.map((c) => (c as { delta?: string }).delta).join('')).toBe('你好，世界');
    // 合批：三个 token 不会变成三片以上
    expect(chunks.length).toBeLessThanOrEqual(3);
  });

  it('stream 可取消：客户端 abort 后服务中止上游请求', async () => {
    let upstreamAborted = false;
    fetchImpl = async (_u, init) =>
      new Response(
        new ReadableStream({
          start(ctrl) {
            // 比 DSML 过滤器的暂扣窗口长，才会在流中途吐出第一片
            ctrl.enqueue(enc.encode(frame('一'.repeat(200))));
            init.signal?.addEventListener('abort', () => {
              upstreamAborted = true;
              ctrl.error(new DOMException('Aborted', 'AbortError'));
            });
          },
          // 读流阶段的中止走 reader.cancel()：上游连接被关掉
          cancel() {
            upstreamAborted = true;
          },
        }),
        { status: 200 },
      );
    const ui = connect();
    const ac = new AbortController();
    const p = ui.call('models.stream', { task: 'translate', messages: msgs }, {
      signal: ac.signal,
      onChunk: () => ac.abort(),
    });
    await expect(p).rejects.toMatchObject({ code: 'cancelled' });
    await new Promise((r) => setTimeout(r, 20));
    expect(upstreamAborted).toBe(true);
    // 用户中止不算失败
    expect((await ui.call('models.usage', {})).all.failures).toBe(0);
  });

  it('没 Key：precondition_failed + no_api_key；英文界面出英文报错', async () => {
    key = undefined;
    fetchImpl = async () => Response.json({});
    const ui = connect();
    await expect(ui.call('models.complete', { task: 'translate', messages: msgs })).rejects.toMatchObject({
      code: 'precondition_failed',
      details: { reason: 'no_api_key', provider: 'DeepSeek' },
    });
    await ui.call('settings.set', { key: 'ui_language', value: 'en' });
    await expect(ui.call('models.complete', { task: 'translate', messages: msgs })).rejects.toMatchObject({
      message: expect.stringContaining('API key is not set'),
    });
    expect(await ui.call('models.hasKey', { provider: 'deepseek' })).toBe(false);
    key = 'sk';
    expect(await ui.call('models.hasKey', { provider: 'deepseek' })).toBe(true);
    expect(await ui.call('models.hasKey', { provider: 'nope' })).toBe(false);
  });

  it('参数：未知任务 invalid_args；选项里带 Key 被拒', async () => {
    const ui = connect();
    await expect(ui.request('models.complete', { task: 'nope', messages: msgs })).rejects.toMatchObject({ code: 'invalid_args' });
    await expect(
      ui.request('models.complete', { task: 'translate', messages: msgs, options: { apiKey: 'x' } }),
    ).rejects.toMatchObject({ code: 'invalid_args' });
  });

  it('助手：agentModel 只给 agent，带服务商、模型与 Key；用量报回服务', async () => {
    const ui = connect('ui');
    await expect(ui.request('models.agentModel', { model: 'deepseek-flash' })).rejects.toMatchObject({ code: 'forbidden' });
    const agent = connect('agent');
    expect(await agent.call('models.agentModel', { model: 'deepseek-flash' })).toEqual({
      provider: 'deepseek',
      model: 'deepseek-flash',
      label: 'V4.1 Flash',
      apiKey: 'sk-test',
    });
    await expect(agent.call('models.agentModel', { model: 'gpt' })).rejects.toMatchObject({ code: 'invalid_args' });
    await agent.call('models.recordUsage', {
      record: {
        at: 1, source: 'agent', task: 'agent', provider: 'deepseek', model: 'deepseek-flash',
        promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0.01, ok: true, ms: 100,
      },
    });
    const usage = await ui.call('models.usage', {});
    expect(usage.byTask.agent).toMatchObject({ calls: 1, totalTokens: 15 });
    expect(usage.byModel['deepseek/deepseek-flash'].costUsd).toBeCloseTo(0.01);
  });

  it('mcp / relay 调不了模型', async () => {
    const mcp = connect('mcp');
    await expect(mcp.request('models.complete', { task: 'translate', messages: msgs })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(mcp.request('models.usage', {})).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('Key 只有 settings 里早年的明文行时也认（服务默认的读法）', async () => {
    svc.close();
    const prev = process.env.DEEPSEEK_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    const { setHandedKeys } = await import('../../keychain/index.js');
    setHandedKeys({});
    try {
      svc = await startKnowledgeService({ appVersion: '9.9.9', dataDir, dbFile: ':memory:', models: { fetch: (u, i) => fetchImpl(u, i) } });
      const ui = connect();
      expect(await ui.call('models.hasKey', { provider: 'deepseek' })).toBe(false);
      await svc.repo.db.execute('INSERT INTO settings (key, value) VALUES (?, ?)', ['deepseek_api_key', 'sk-legacy']);
      expect(await ui.call('models.hasKey', { provider: 'deepseek' })).toBe(true);
      setHandedKeys({ deepseek: 'sk-handed' });
      fetchImpl = async () => Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
      let auth = '';
      const inner = fetchImpl;
      fetchImpl = (u, i) => ((auth = (i.headers as Record<string, string>).Authorization), inner(u, i));
      await ui.call('models.complete', { task: 'translate', messages: msgs });
      expect(auth).toBe('Bearer sk-handed');
    } finally {
      setHandedKeys(null);
      if (prev !== undefined) process.env.DEEPSEEK_API_KEY = prev;
    }
  });
});
