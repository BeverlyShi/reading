/**
 * smoke-test.mjs — 对着**真实用户库**跑一遍分发（node smoke-test.mjs）。
 *
 * 不是单测（那些在 packages/core 里，跑内存库）：这一份验的是「reading-mcp 从 stdio 连上来，
 * 库路径、迁移、钥匙串这些真东西都对不对」。**只读，不写任何东西。**
 *
 * 工具面 V2 · 批 0：六件工具都已注册但还没接实现，所以这里只验两件事——清单是不是六件、
 * 每一件被调到时说的是不是人话（读三件在本进程说「还在开发中」，写三件转发给 app，app 没开
 * 时说清为什么要 app）。各档的真实取数随批 1–5 各自补回来。
 */

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = dirname(fileURLToPath(import.meta.url));

const EXPECTED_TOOLS = [
  'check_feeds', 'manage_feeds',
  'browse_topics', 'manage_topics', 'edit_page',
  'get_relation_map',
  'get_app_context',
];

const client = new Client({ name: 'reading-mcp-smoke', version: '0.1.0' });
await client.connect(new StdioClientTransport({
  command: process.execPath,
  args: [join(here, 'bin', 'reading-mcp.js')],
  stderr: 'inherit',
}));

/** 只要那句错误话：拿到 isError 的正文（没报错反而是意外，当场说出来）。 */
const callForError = async (name, args) => {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? '';
  if (!res.isError) {
    console.log(`\n── ${name} → 预期报错却成功了：${text.slice(0, 120)}`);
    return null;
  }
  if (text.trim().length < 10) {
    console.log(`\n── ${name} → 报错了，但这句话不像人话：${JSON.stringify(text)}`);
    return null;
  }
  console.log(`\n── ${name}（预期内报错）\n${text}`);
  return text;
};

const tools = await client.listTools();
console.log('工具清单:', tools.tools.map(t => t.name).join(', '));
const names = tools.tools.map(t => t.name);
if (names.join(',') !== EXPECTED_TOOLS.join(',')) {
  throw new Error(`工具清单应为七件且顺序一致，实际为 ${names.join(', ')}`);
}

// 六件都还没接实现：每一件都得给出一句模型能照做的话，而不是一串技术异常
for (const name of EXPECTED_TOOLS.filter(name => name !== 'get_app_context')) await callForError(name, {});

// get_app_context 无参、不会报错：app 没开回 app_running: false，开着回当前现场
{
  const res = await client.callTool({ name: 'get_app_context', arguments: {} });
  const text = res.content?.[0]?.text ?? '';
  if (res.isError) throw new Error(`get_app_context 不该报错：${text}`);
  console.log(`\n── get_app_context\n${text}`);
}

// 工具名抄错是常态：报错里得把现在有哪七件列出来
await callForError('browse_library', {});

await client.close();
console.log('\n冒烟完成。');
