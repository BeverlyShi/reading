/**
 * 助手接上知识库服务后（任务 11b）：模型配置与 Key 向服务取（models.agentModel），每轮用量报回服务（models.recordUsage）。
 */
import { ChangeBus } from '@reading/core/api';
import { createModelService, memoryEndpointPair, ServiceServer, type Endpoint, type EmitterPortLike } from '@reading/core/service';
import { afterEach, describe, expect, it } from 'vitest';

import { connectModelService, type HostPort } from '../host.js';
import { agentUsage, resolveAgentModel, setAgentModelSource } from '../models.js';

/** 把内存端点包成 Electron MessagePortMain 的样子（on/off/start） */
function asEmitterPort(ep: Endpoint): EmitterPortLike {
  const offs = new Map<unknown, () => void>();
  return {
    postMessage: (m) => ep.post(m),
    on(event: 'message' | 'close', l: (e: { data: unknown }) => void) {
      if (event === 'message') offs.set(l, ep.onMessage((data) => l({ data })));
      return this;
    },
    off(_event: 'message' | 'close', l: unknown) {
      offs.get(l)?.();
      return this;
    },
    start() {},
    close: () => ep.close(),
  } as EmitterPortLike;
}

afterEach(() => setAgentModelSource(null));

describe('助手的模型来源', () => {
  it('有服务端口时：Key 从服务来，用量报到服务', async () => {
    const models = createModelService({ fetch: async () => new Response('{}'), readKey: async () => 'sk-from-service' });
    const server = new ServiceServer({ handlers: models.handlers, bus: new ChangeBus('t') });
    const [svcSide, agentSide] = memoryEndpointPair();
    server.connect(svcSide, 'agent');

    let deliver: ((p: EmitterPortLike) => void) | null = null;
    const port: HostPort = {
      post() {},
      onMessage() {},
      onServicePort: (l) => {
        deliver = l;
      },
    };
    const client = connectModelService(port);
    expect(client).not.toBeNull();
    deliver!(asEmitterPort(agentSide));

    expect(await resolveAgentModel('deepseek-flash')).toEqual({
      provider: 'deepseek',
      model: 'deepseek-flash',
      label: 'V4.1 Flash',
      apiKey: 'sk-from-service',
    });

    agentUsage.record({
      at: 1, source: 'agent', task: 'agent', provider: 'deepseek', model: 'deepseek-flash',
      usage: { promptTokens: 7, completionTokens: 3, totalTokens: 10 }, costUsd: 0.002, ok: true, ms: 5,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(models.usage.snapshot().byTask.agent).toMatchObject({ calls: 1, totalTokens: 10 });
    client!.close();
  });

  it('没有服务端口（命令行、评测台）：本进程查网关', async () => {
    expect(connectModelService({ post() {}, onMessage() {} })).toBeNull();
    const prev = process.env.DEEPSEEK_API_KEY;
    process.env.DEEPSEEK_API_KEY = 'sk-env';
    try {
      expect(await resolveAgentModel('deepseek-v4-pro')).toMatchObject({ provider: 'deepseek', model: 'deepseek-v4-pro', apiKey: 'sk-env' });
    } finally {
      if (prev === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = prev;
    }
  });
});
