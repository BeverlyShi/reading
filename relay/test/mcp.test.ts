import { describe, expect, it } from 'vitest';
import { connectDevice, mcpDirect, newDevice, rpc } from './helpers';

describe('MCP 端点（本地应答）', () => {
  const deviceId = crypto.randomUUID();

  it('initialize 回协商后的版本与 serverInfo', async () => {
    const res = await mcpDirect(deviceId, rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} }));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(res.headers.get('Mcp-Session-Id')).toBeNull();
    const body = await res.json<any>();
    expect(body.result.protocolVersion).toBe('2025-06-18');
    expect(body.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(body.result.serverInfo.name).toBe('readingwiki-relay');
    expect(body.result.serverInfo.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(body.result.instructions).toContain('reading-wiki');
  });

  it('initialize 版本不支持时回 2025-06-18', async () => {
    const res = await mcpDirect(deviceId, rpc('initialize', { protocolVersion: '1999-01-01' }));
    expect((await res.json<any>()).result.protocolVersion).toBe('2025-06-18');
  });

  it('ping 回空对象，id 原样', async () => {
    const res = await mcpDirect(deviceId, rpc('ping', undefined, 'abc'));
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 'abc', result: {} });
  });

  it('通知回 202 空体', async () => {
    const res = await mcpDirect(deviceId, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('');
  });

  it('未知方法 -32601', async () => {
    const res = await mcpDirect(deviceId, rpc('resources/list'));
    expect((await res.json<any>()).error.code).toBe(-32601);
  });

  it('坏 JSON -32700', async () => {
    const res = await mcpDirect(deviceId, '{not json');
    expect((await res.json<any>()).error.code).toBe(-32700);
  });

  it('批量请求 400', async () => {
    const res = await mcpDirect(deviceId, [rpc('ping')]);
    expect(res.status).toBe(400);
  });

  it('GET / DELETE 回 405', async () => {
    for (const method of ['GET', 'DELETE']) {
      const res = await mcpDirect(deviceId, '', { method, body: undefined } as RequestInit);
      expect(res.status).toBe(405);
    }
  });

  it('协议版本头：支持的放行，缺省放行，其他 400', async () => {
    for (const v of ['2025-03-26', '2025-06-18', '2025-11-25']) {
      const res = await mcpDirect(deviceId, rpc('ping'), { headers: { 'MCP-Protocol-Version': v } });
      expect(res.status).toBe(200);
    }
    expect((await mcpDirect(deviceId, rpc('ping'))).status).toBe(200);
    const bad = await mcpDirect(deviceId, rpc('ping'), { headers: { 'MCP-Protocol-Version': '2024-11-05' } });
    expect(bad.status).toBe(400);
  });
});

describe('MCP 端点（转发）', () => {
  it('tools/call 设备离线（中文）→ isError 文本', async () => {
    const res = await mcpDirect(crypto.randomUUID(), rpc('tools/call', { name: 'echo', arguments: {} }));
    const body = await res.json<any>();
    expect(body.result).toEqual({
      content: [{ type: 'text', text: '深读没有运行。请打开深读 app 后再试一次。' }],
      isError: true,
    });
  });

  it('tools/call 设备离线（英文，按上次 hello 的 lang）→ isError 文本', async () => {
    const dev = newDevice();
    const { ws, closed } = await connectDevice(dev, { lang: 'en' });
    ws.close(1000, 'bye');
    await closed;
    const res = await mcpDirect(dev.deviceId, rpc('tools/call', { name: 'echo', arguments: {} }));
    const body = await res.json<any>();
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toBe('ReadingWiki is not running. Open the ReadingWiki app and try again.');
  });

  it('tools/list 离线：没缓存回空，有缓存回缓存', async () => {
    const dev = newDevice();
    const empty = await mcpDirect(dev.deviceId, rpc('tools/list'));
    expect((await empty.json<any>()).result).toEqual({ tools: [] });

    const tools = { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] };
    const { ws, closed } = await connectDevice(dev, { onCall: () => tools });
    const live = await mcpDirect(dev.deviceId, rpc('tools/list'));
    expect((await live.json<any>()).result).toEqual(tools);
    ws.close(1000, 'bye');
    await closed;

    const cached = await mcpDirect(dev.deviceId, rpc('tools/list'));
    expect((await cached.json<any>()).result).toEqual(tools);
  });

  it('tools/call 完整转发：结果原样回来', async () => {
    const dev = newDevice();
    const { ws, frames } = await connectDevice(dev, {
      onCall: (frame) => ({
        content: [{ type: 'text', text: JSON.stringify(frame.params) }],
        structuredContent: { echoed: true },
      }),
    });
    const params = { name: 'echo', arguments: { text: '你好', n: 1 } };
    const res = await mcpDirect(dev.deviceId, rpc('tools/call', params, 7));
    const body = await res.json<any>();
    expect(body).toEqual({
      jsonrpc: '2.0',
      id: 7,
      result: { content: [{ type: 'text', text: JSON.stringify(params) }], structuredContent: { echoed: true } },
    });
    const call = frames.find((f) => f.type === 'call');
    expect(call?.method).toBe('tools/call');
    expect(call?.params).toEqual(params);
    ws.close(1000, 'bye');
  });

  it('设备回 error 帧 → JSON-RPC error 原样', async () => {
    const dev = newDevice();
    const res0 = await connectDevice(dev);
    res0.ws.addEventListener('message', (e) => {
      const f = JSON.parse(e.data as string);
      if (f.type === 'call') {
        res0.ws.send(JSON.stringify({ type: 'error', id: f.id, error: { code: -32602, message: 'bad args' } }));
      }
    });
    const res = await mcpDirect(dev.deviceId, rpc('tools/call', { name: 'x' }));
    expect((await res.json<any>()).error).toEqual({ code: -32602, message: 'bad args' });
    res0.ws.close(1000, 'bye');
  });

  it('调用途中设备断开 → 立即离线文本，不干等', async () => {
    const dev = newDevice();
    const { ws } = await connectDevice(dev);
    ws.addEventListener('message', (e) => {
      if (JSON.parse(e.data as string).type === 'call') ws.close(1000, 'bye');
    });
    const res = await mcpDirect(dev.deviceId, rpc('tools/call', { name: 'slow' }));
    expect((await res.json<any>()).result.content[0].text).toContain('深读没有运行');
  });
});
