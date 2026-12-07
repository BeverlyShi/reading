import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_MODELS, agentProviders, createGateway, NoApiKeyError, PROVIDERS, TASK_MODELS, type FetchLike,
} from '../index.js';
import { AGENT_MODEL_IDS } from '../../agent.js';
import { DEEPSEEK_TOOLS_BASE_URL } from '../../deepseek/index.js';
import { readProviderKey, resetKeyCache } from '../node.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function sse(lines: string[]): Response {
  const enc = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(c) {
      for (const l of lines) c.enqueue(enc.encode(`data: ${l}\n`));
      c.enqueue(enc.encode('data: [DONE]\n'));
      c.close();
    },
  }), { status: 200 });
}

function gw(fetcher: FetchLike, key: string | undefined = 'sk-test') {
  return createGateway({ fetch: fetcher, readKey: async () => key, warn: () => {} });
}

describe('模型网关', () => {
  it('非流式：按任务表选模型、带 Key、解析结果并记用量', async () => {
    const fetcher = vi.fn<FetchLike>(async () => json({
      choices: [{ message: { content: '你好' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    }));
    const g = gw(fetcher);
    const res = await g.chatComplete('translate', [{ role: 'user', content: 'hi' }], { temperature: 0.2 });
    expect(res).toMatchObject({ content: '你好', finishReason: 'stop', model: TASK_MODELS.translate.model });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(`${PROVIDERS.deepseek.baseUrl}/chat/completions`);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    expect(JSON.parse(init.body as string).model).toBe(TASK_MODELS.translate.model);
    const snap = g.usage.snapshot();
    expect(snap.byTask.translate).toMatchObject({ calls: 1, failures: 0, totalTokens: 12 });
    expect(g.usage.recent()[0]).toMatchObject({ source: 'task', provider: 'deepseek', ok: true });
  });

  it('没有 Key 抛 NoApiKeyError，不发请求、不记失败', async () => {
    const fetcher = vi.fn<FetchLike>();
    const g = gw(fetcher, '');
    await expect(g.chatComplete('category', [])).rejects.toBeInstanceOf(NoApiKeyError);
    expect(fetcher).not.toHaveBeenCalled();
    expect(g.usage.snapshot().all.calls).toBe(0);
  });

  it('opts.apiKey 优先于 readKey', async () => {
    const fetcher = vi.fn<FetchLike>(async () => json({ choices: [{ message: { content: 'x' } }] }));
    const g = gw(fetcher, '');
    await g.chatComplete('translate', [], { apiKey: 'sk-given' });
    expect((fetcher.mock.calls[0][1].headers as Record<string, string>).Authorization).toBe('Bearer sk-given');
  });

  it('4xx 按既有口径报错并记一次失败', async () => {
    const g = gw(async () => new Response('bad key', { status: 401 }));
    await expect(g.chatComplete('translate', [])).rejects.toThrow('DeepSeek 401: bad key');
    expect(g.usage.snapshot().all).toMatchObject({ calls: 1, failures: 1 });
  });

  it('流式：拼正文、工具调用与 usage', async () => {
    const g = gw(async () => sse([
      JSON.stringify({ choices: [{ delta: { content: '你' } }] }),
      JSON.stringify({ choices: [{ delta: { content: '好' }, finish_reason: 'stop' }] }),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }),
    ]));
    const deltas: string[] = [];
    const res = await g.chatStream('transcriptClean', [], { onDelta: t => deltas.push(t) });
    expect(res.content).toBe('你好');
    expect(deltas.join('')).toBe('你好');
    expect(res.usage?.totalTokens).toBe(5);
    expect(g.usage.snapshot().byTask.transcriptClean.totalTokens).toBe(5);
  });

  it('hasKey：未知服务商与读 Key 抛错都当没有', async () => {
    const g = createGateway({ fetch: vi.fn(), readKey: async () => { throw new Error('keychain'); } });
    expect(await g.hasKey('deepseek')).toBe(false);
    expect(await gw(vi.fn()).hasKey('nope')).toBe(false);
    expect(await gw(vi.fn()).hasKey('deepseek')).toBe(true);
  });
});

describe('登记表', () => {
  it('助手下拉里的每个模型都登记了服务商与 Pi 模型 id', () => {
    for (const id of AGENT_MODEL_IDS) {
      expect(PROVIDERS[AGENT_MODELS[id].provider]).toBeDefined();
      expect(AGENT_MODELS[id].model).toBeTruthy();
    }
    expect(agentProviders()).toEqual(['deepseek']);
  });

  it('DeepSeek 工具接口地址与对话同一处登记', () => {
    expect(DEEPSEEK_TOOLS_BASE_URL).toBe(`${PROVIDERS.deepseek.baseUrl}/v1/tools`);
  });
});

describe('Node 侧读 Key', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetKeyCache();
  });

  it('环境变量优先', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', ' sk-env ');
    expect(await readProviderKey('deepseek')).toBe('sk-env');
  });

  it('桌面 app 交来的 Key', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', '');
    const { setHandedKeys } = await import('../../keychain/index.js');
    setHandedKeys({ deepseek: 'sk-handed' });
    try {
      expect(await readProviderKey('deepseek')).toBe('sk-handed');
    } finally {
      setHandedKeys(null);
    }
  });
});
