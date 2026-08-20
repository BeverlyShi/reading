/**
 * smoke-test.mjs — 薄桥转发逻辑的冒烟测试（node --test，不进仓库的 vitest）
 *
 * 跑法：node mcpb-bridge/smoke-test.mjs
 *
 * 只验薄桥自己那点事：请求形状（URL / 方法 / token 头 / body）、ok:false 转错误、
 * 端口探测与重探。工具执行本身由 app 侧的测试覆盖，这里不碰。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { BridgeError, PORT_CANDIDATES, TOOLS, callTimeoutMs, createBridge } from './bridge.js';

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

test('工具清单与 app 侧的七件工具一致', () => {
  assert.deepEqual(TOOLS.map(t => t.name), [
    'list_books',
    'search_library',
    'read_excerpts',
    'read_outline',
    'import_article',
    'distill_to_canvas',
    'write_article',
  ]);
  // 必填参数不能漏：app 侧缺 query / book_id / topic_id / url / items 会直接报错
  const required = Object.fromEntries(TOOLS.map(t => [t.name, t.inputSchema.required ?? []]));
  assert.deepEqual(required.search_library, ['query']);
  assert.deepEqual(required.read_excerpts, ['book_id']);
  assert.deepEqual(required.read_outline, ['topic_id']);
  assert.deepEqual(required.list_books, []);
  assert.deepEqual(required.import_article, ['url']);
  assert.deepEqual(required.distill_to_canvas, ['topic_id', 'items']);
  assert.deepEqual(required.write_article, ['topic_id']);
});

test('写入工具的入参形状：items 的 statement 必填、write_article 的可选项齐全', () => {
  const byName = Object.fromEntries(TOOLS.map(t => [t.name, t.inputSchema]));
  const item = byName.distill_to_canvas.properties.items.items;
  assert.deepEqual(item.required, ['statement']);
  assert.deepEqual(item.properties.excerpt.required, ['text']);
  assert.ok('source_book_id' in item.properties.excerpt.properties);
  // 上限 20 条与 app 侧 DISTILL_ITEMS_MAX 一致，写在描述里给模型看
  assert.match(byName.distill_to_canvas.properties.items.description, /20/);
  assert.deepEqual(
    Object.keys(byName.write_article.properties),
    ['topic_id', 'island_id', 'instructions'],
  );
  // 三件写入工具都要在描述里点明会写数据，否则模型会当成只读工具随手调
  for (const name of ['import_article', 'distill_to_canvas', 'write_article']) {
    assert.match(TOOLS.find(t => t.name === name).description, /写入/);
  }
});

test('调用超时按工具分档，各档比 Rust 侧多 20 秒', () => {
  assert.equal(callTimeoutMs('import_article'), 320_000);
  assert.equal(callTimeoutMs('write_article'), 620_000);
  assert.equal(callTimeoutMs('list_books'), 130_000);
  assert.equal(callTimeoutMs('distill_to_canvas'), 130_000);
  assert.equal(callTimeoutMs('未知工具'), 130_000);
});

test('超时错误里报的是这件工具那一档的秒数', async () => {
  const timeout = () => Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  const { impl } = fakeFetch(async url => {
    if (url.endsWith('/ping')) return jsonResponse(200, { ok: true });
    throw timeout();
  });

  const bridge = createBridge({ token: 'tk', fetchImpl: impl });
  await assert.rejects(
    () => bridge.call('write_article', { topic_id: 't1' }),
    e => e instanceof BridgeError && e.message.includes('超过 620 秒'),
  );
  await assert.rejects(
    () => bridge.call('import_article', { url: 'https://example.com' }),
    e => e instanceof BridgeError && e.message.includes('超过 320 秒'),
  );
  await assert.rejects(
    () => bridge.call('list_books', {}),
    e => e instanceof BridgeError && e.message.includes('超过 130 秒'),
  );
});

test('调用先探端口，再 POST /mcp/call（带 token 头与 {tool,args} body）', async () => {
  const { impl, calls } = fakeFetch(async url => {
    if (url.endsWith('/ping')) {
      return url.includes(`:${PORT_CANDIDATES[1]}`)
        ? jsonResponse(200, { ok: true })
        : Promise.reject(new TypeError('fetch failed'));
    }
    return jsonResponse(200, { ok: true, result: { books: [] } });
  });

  const bridge = createBridge({ token: 'tk', fetchImpl: impl });
  const result = await bridge.call('list_books', { query: '活着' });

  assert.deepEqual(result, { books: [] });
  const post = calls.at(-1);
  assert.equal(post.url, `http://127.0.0.1:${PORT_CANDIDATES[1]}/mcp/call`);
  assert.equal(post.init.method, 'POST');
  assert.equal(post.init.headers['X-Import-Token'], 'tk');
  assert.deepEqual(JSON.parse(post.init.body), { tool: 'list_books', args: { query: '活着' } });
  // 端口缓存住了：第二次调用不再重探
  const pings = calls.filter(c => c.url.endsWith('/ping')).length;
  await bridge.call('list_books', {});
  assert.equal(calls.filter(c => c.url.endsWith('/ping')).length, pings);
});

test('ok:false 原样翻成 BridgeError，正文就是 app 给的那句话', async () => {
  const { impl } = fakeFetch(async url =>
    url.endsWith('/ping')
      ? jsonResponse(200, { ok: true })
      : jsonResponse(200, { ok: false, error: '缺少 book_id 参数' }));

  const bridge = createBridge({ token: 'tk', fetchImpl: impl });
  await assert.rejects(
    () => bridge.call('read_excerpts', {}),
    e => e instanceof BridgeError && e.message === '缺少 book_id 参数',
  );
});

test('401 给出「token 不对」的人话，且不当成网络故障重探', async () => {
  const { impl, calls } = fakeFetch(async url =>
    url.endsWith('/ping')
      ? jsonResponse(200, { ok: true })
      : jsonResponse(401, { ok: false, error: 'BAD_TOKEN' }));

  const bridge = createBridge({ token: 'wrong', fetchImpl: impl });
  await assert.rejects(
    () => bridge.call('list_books', {}),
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
    () => bridge.call('list_books', {}),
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
  await bridge.call('list_books', {});
  assert.equal(bridge.port, PORT_CANDIDATES[0]);

  // app 重启，落到了下一个候选端口
  alive = PORT_CANDIDATES[2];
  const result = await bridge.call('list_books', {});
  assert.equal(result, 'ok');
  assert.equal(bridge.port, PORT_CANDIDATES[2]);
  assert.equal(calls.filter(c => c.url.endsWith('/mcp/call')).length, 3); // 首次 + 失败一次 + 重试
});

test('配了固定端口就只认它，不再遍历候选表', async () => {
  const { impl, calls } = fakeFetch(async url =>
    url.endsWith('/ping') ? jsonResponse(200, { ok: true }) : jsonResponse(200, { ok: true, result: 1 }));

  const bridge = createBridge({ token: 'tk', port: 20000, fetchImpl: impl });
  await bridge.call('list_books', {});
  assert.ok(calls.every(c => c.url.includes(':20000')));
});
