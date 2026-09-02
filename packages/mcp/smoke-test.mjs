/**
 * smoke-test.mjs — 对着**真实用户库**跑一遍只读工具（node smoke-test.mjs）。
 *
 * 不是单测（那些在 packages/core 里，跑内存库）：这一份验的是「app 关着的时候，
 * reading-mcp 从 stdio 连上来能不能真的把主题、书目和原文取回去」——库路径、迁移、
 * 钥匙串全都是真的。**只读，不写任何东西。**
 *
 * browse_library 三档挨个走一遍：无参列主题 → 传 topic_id 列书 → 传 book_id 读原文。
 *
 * import_article 是转发写工具，这里只验「入参不是网址时说的是不是人话」那条路径：url 故意
 * 写成非网址，无论 app 开没开都在抓取之前就被挡下来，一个字也写不进去。
 */

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = dirname(fileURLToPath(import.meta.url));

const client = new Client({ name: 'reading-mcp-smoke', version: '0.1.0' });
await client.connect(new StdioClientTransport({
  command: process.execPath,
  args: [join(here, 'bin', 'reading-mcp.js')],
  stderr: 'inherit',
}));

const call = async (name, args) => {
  const started = Date.now();
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? '';
  const ms = Date.now() - started;
  if (res.isError) {
    console.log(`\n── ${name}（${ms}ms）→ isError\n${text}`);
    return null;
  }
  console.log(`\n── ${name}（${ms}ms）`);
  return JSON.parse(text);
};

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
if (tools.tools.length !== 2) throw new Error(`工具数量应为 2，实际为 ${tools.tools.length}`);

// ── 第 1 档：主题总览 ───────────────────────────────────────────────────────
const overview = await call('browse_library', {});
console.log(`书库共 ${overview.total_books} 本，主题 ${overview.topics.length} 个，未归类 ${overview.uncategorized.books} 本：`);
for (const t of overview.topics) {
  console.log(`  ${t.topic_id} | ${t.name} | ${t.books} 本`);
}

// ── 第 2 档：列某个主题下的书 ───────────────────────────────────────────────
const topicId = process.argv[2] ?? overview.topics[0]?.topic_id ?? 'uncategorized';
const listed = await call('browse_library', { topic_id: topicId });
for (const b of listed?.books ?? []) {
  console.log(`  ${b.book_id} | 《${b.title}》${b.author ? `（${b.author}）` : ''} | ${b.type} | ${b.status}`);
}

// ── 第 3 档：读一本书的原文（只读第一页，验分页字段齐不齐）────────────────────
const bookId = process.argv[3] ?? listed?.books?.[0]?.book_id;
if (bookId) {
  const read = await call('browse_library', { book_id: bookId, max_chars: 2000 });
  if (read) {
    console.log(`《${read.title}》全文 ${read.total_chars} 字，本次自 ${read.offset} 起取 ${read.returned_chars} 字，还有更多：${read.has_more}`);
    console.log(`  ${(read.text ?? '').slice(0, 160).replace(/\s+/g, ' ')}…`);
  }
}

// book_id 抄错是常态：报错里得说清 id 该从哪儿来，不能只回一句「找不到」
await callForError('browse_library', { book_id: '__smoke_不存在的书__' });

// 转发写工具：url 不是网址时说人话（app 开没开都一样），这一句在抓取之前就挡下了
await callForError('import_article', { url: '__smoke_不是链接__' });

await client.close();
console.log('\n冒烟完成。');
