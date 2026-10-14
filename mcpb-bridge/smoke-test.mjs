/**
 * smoke-test.mjs — 薄桥转发逻辑的冒烟测试（node --test，不进仓库的 vitest）
 *
 * 跑法：node mcpb-bridge/smoke-test.mjs
 *
 * 只验薄桥自己那点事：请求形状（URL / 方法 / token 头 / body）、ok:false 转错误、
 * 端口探测与重探、按 app 界面语言选工具说明与报错语言。工具执行本身由 app 侧的测试覆盖，这里不碰。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BridgeError, PORT_CANDIDATES, TOOLS, TOOLS_EN, callTimeoutMs, createBridge, toolsFor,
} from './bridge.js';

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

/** 记录每次 fetch 的假实现：routes 按 url 前缀给应答 */
function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { impl, calls };
}

test('工具清单与 app 侧的七件一致', () => {
  assert.deepEqual(TOOLS.map(t => t.name), [
    'check_feeds',
    'manage_feeds',
    'write_feed_digest',
    'browse_topics',
    'manage_topics',
    'edit_page',
    'get_relation_map',
  ]);
  // 必填参数不能漏：读工具靠传哪个参数定档，动作型工具缺 action 会直接报错
  const required = Object.fromEntries(TOOLS.map(t => [t.name, t.inputSchema.required ?? []]));
  assert.deepEqual(required.check_feeds, []);
  assert.deepEqual(required.browse_topics, []);
  assert.deepEqual(required.get_relation_map, []);
  assert.deepEqual(required.manage_feeds, ['action']);
  assert.deepEqual(required.manage_topics, ['action']);
  assert.deepEqual(required.edit_page, ['action']);
  assert.deepEqual(required.write_feed_digest, ['markdown']);
});

test('英文版工具清单同名同序，按语言选版本', () => {
  assert.deepEqual(TOOLS_EN.map(t => t.name), TOOLS.map(t => t.name));
  assert.equal(toolsFor('en'), TOOLS_EN);
  assert.equal(toolsFor('zh'), TOOLS);
  assert.equal(toolsFor(undefined), TOOLS);
});

test('列工具前带 token 问 /mcp/lang：en 给英文版，报错也随之换英文', async () => {
  const { impl, calls } = fakeFetch(async url => {
    if (url.endsWith('/ping')) return jsonResponse(200, { ok: true });
    if (url.endsWith('/mcp/lang')) return jsonResponse(200, { ok: true, ui_language: 'en' });
    return jsonResponse(401, { ok: false, error: 'BAD_TOKEN' });
  });

  const bridge = createBridge({ token: 'tk', fetchImpl: impl });
  assert.equal(bridge.lang, 'zh');
  assert.equal(await bridge.uiLanguage(), 'en');
  const langCall = calls.find(c => c.url.endsWith('/mcp/lang'));
  assert.equal(langCall.init.headers['X-Import-Token'], 'tk');
  assert.equal(bridge.lang, 'en');
  await assert.rejects(
    () => bridge.call('browse_topics', {}),
    e => e instanceof BridgeError && e.message.startsWith('Wrong token'),
  );
});

test('问不到语言（app 没开 / 旧版 app 404 / token 不对）一律按中文', async () => {
  const closed = createBridge({
    token: 'tk',
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.equal(await closed.uiLanguage(), 'zh');
  await assert.rejects(
    () => closed.call('browse_topics', {}),
    e => e instanceof BridgeError && e.message.includes('连不上 Reading'),
  );

  for (const status of [404, 401]) {
    const old = createBridge({
      token: 'tk',
      fetchImpl: async url => (url.endsWith('/ping')
        ? jsonResponse(200, { ok: true })
        : jsonResponse(status, { ok: false, error: 'NOT_FOUND' })),
    });
    assert.equal(await old.uiLanguage(), 'zh');
  }
});

test('app 关掉后：工具说明回到中文，但「连不上」仍用最近一次问到的语言', async () => {
  let alive = true;
  const bridge = createBridge({
    token: 'tk',
    fetchImpl: async url => {
      if (!alive) throw new TypeError('fetch failed');
      if (url.endsWith('/mcp/lang')) return jsonResponse(200, { ok: true, ui_language: 'en' });
      return jsonResponse(200, { ok: true });
    },
  });
  assert.equal(await bridge.uiLanguage(), 'en');
  alive = false;
  assert.equal(await bridge.uiLanguage(), 'zh');
  await assert.rejects(
    () => bridge.call('browse_topics', {}),
    e => e instanceof BridgeError && e.message.startsWith("Can't reach Reading"),
  );
});

test('写入工具在描述里点明会写数据，否则模型会当成只读工具随手调', () => {
  for (const name of ['manage_feeds', 'manage_topics', 'edit_page']) {
    assert.match(TOOLS.find(t => t.name === name).description, /写入/);
  }
});

test('调用超时按工具分档，各档比 Rust 侧多 5 秒，都在 Claude 的 240 秒之内', () => {
  // 只有 manage_topics 走长档：它的 move 动作接了原 import_article 的抓取解析职责
  assert.equal(callTimeoutMs('manage_topics'), 230_000);
  assert.equal(callTimeoutMs('edit_page'), 125_000);
  assert.equal(callTimeoutMs('browse_topics'), 125_000);
  assert.equal(callTimeoutMs('未知工具'), 125_000);
});

test('超时：manage_topics 说导入仍在后台，其余报这件工具那一档的秒数', async () => {
  const timeout = () => Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  const { impl } = fakeFetch(async url => {
    if (url.endsWith('/ping')) return jsonResponse(200, { ok: true });
    throw timeout();
  });

  const bridge = createBridge({ token: 'tk', fetchImpl: impl });
  await assert.rejects(
    () => bridge.call('manage_topics', { action: 'move', items: ['https://example.com'] }),
    e => e instanceof BridgeError && e.message.includes('导入仍在后台进行'),
  );
  await assert.rejects(
    () => bridge.call('browse_topics', {}),
    e => e instanceof BridgeError && e.message.includes('超过 125 秒'),
  );
});

test('调用先探端口，再 POST /mcp/call（带 token 头与 {tool,args} body）', async () => {
  const { impl, calls } = fakeFetch(async url => {
    if (url.endsWith('/ping')) {
      return url.includes(`:${PORT_CANDIDATES[1]}`)
        ? jsonResponse(200, { ok: true })
        : Promise.reject(new TypeError('fetch failed'));
    }
    return jsonResponse(200, { ok: true, result: { topics: [], total_books: 0 } });
  });

  const bridge = createBridge({ token: 'tk', fetchImpl: impl });
  const result = await bridge.call('browse_topics', {});

  assert.deepEqual(result, { topics: [], total_books: 0 });
  const post = calls.at(-1);
  assert.equal(post.url, `http://127.0.0.1:${PORT_CANDIDATES[1]}/mcp/call`);
  assert.equal(post.init.method, 'POST');
  assert.equal(post.init.headers['X-Import-Token'], 'tk');
  assert.deepEqual(JSON.parse(post.init.body), { tool: 'browse_topics', args: {} });
  // 端口缓存住了：第二次调用不再重探
  const pings = calls.filter(c => c.url.endsWith('/ping')).length;
  await bridge.call('browse_topics', {});
  assert.equal(calls.filter(c => c.url.endsWith('/ping')).length, pings);
});

test('ok:false 原样翻成 BridgeError，正文就是 app 给的那句话', async () => {
  const { impl } = fakeFetch(async url =>
    url.endsWith('/ping')
      ? jsonResponse(200, { ok: true })
      : jsonResponse(200, { ok: false, error: '没有叫「x」的页面，库里也没有相近的名字' }));

  const bridge = createBridge({ token: 'tk', fetchImpl: impl });
  await assert.rejects(
    () => bridge.call('browse_topics', { page: 'x' }),
    e => e instanceof BridgeError && e.message === '没有叫「x」的页面，库里也没有相近的名字',
  );
});

test('401 给出「token 不对」的人话，且不当成网络故障重探', async () => {
  const { impl, calls } = fakeFetch(async url =>
    url.endsWith('/ping')
      ? jsonResponse(200, { ok: true })
      : jsonResponse(401, { ok: false, error: 'BAD_TOKEN' }));

  const bridge = createBridge({ token: 'wrong', fetchImpl: impl });
  await assert.rejects(
    () => bridge.call('browse_topics', {}),
    e => e instanceof BridgeError && e.message.includes('token 不对'),
  );
  assert.equal(calls.filter(c => c.url.endsWith('/mcp/call')).length, 1);
});

test('app 没开：候选端口全不通 → 一句可执行的错误', async () => {
  const { impl } = fakeFetch(async () => {
    throw new TypeError('fetch failed');
  });
  const bridge = createBridge({ token: 'tk', fetchImpl: impl });
  await assert.rejects(
    () => bridge.call('browse_topics', {}),
    e => e instanceof BridgeError && e.message.includes('连不上 Reading'),
  );
});

test('app 换了端口：连接被拒后重探一次并重试', async () => {
  let alive = PORT_CANDIDATES[0];
  const { impl, calls } = fakeFetch(async url => {
    const port = Number(url.split(':')[2].split('/')[0]);
    if (port !== alive) throw new TypeError('connect ECONNREFUSED');
    return url.endsWith('/ping')
      ? jsonResponse(200, { ok: true })
      : jsonResponse(200, { ok: true, result: 'ok' });
  });

  const bridge = createBridge({ token: 'tk', fetchImpl: impl });
  await bridge.call('browse_topics', {});
  assert.equal(bridge.port, PORT_CANDIDATES[0]);

  // app 重启，落到了下一个候选端口
  alive = PORT_CANDIDATES[2];
  const result = await bridge.call('browse_topics', {});
  assert.equal(result, 'ok');
  assert.equal(bridge.port, PORT_CANDIDATES[2]);
  assert.equal(calls.filter(c => c.url.endsWith('/mcp/call')).length, 3); // 首次 + 失败一次 + 重试
});

test('配了固定端口就只认它，不再遍历候选表', async () => {
  const { impl, calls } = fakeFetch(async url =>
    url.endsWith('/ping') ? jsonResponse(200, { ok: true }) : jsonResponse(200, { ok: true, result: 1 }));

  const bridge = createBridge({ token: 'tk', port: 20000, fetchImpl: impl });
  await bridge.call('browse_topics', {});
  assert.ok(calls.every(c => c.url.includes(':20000')));
});
