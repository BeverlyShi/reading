/**
 * smoke-test.mjs — 对着**真实用户库**跑一遍三件只读工具（node smoke-test.mjs）。
 *
 * 不是单测（那些在 packages/core 里，跑内存库）：这一份验的是「app 关着的时候，
 * reading-mcp 从 stdio 连上来能不能真的把书、段落、卡片取回去」——库路径、迁移、
 * 钥匙串、检索链路全都是真的。**只读，不写任何东西。**
 *
 * search_library 需要网络与向量化 Key；取不到时它会返回一句人话错误，本脚本原样打印
 * 并继续，不视为失败。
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

const tools = await client.listTools();
console.log('工具清单:', tools.tools.map(t => t.name).join(', '));

const overview = await call('browse_library', {});
console.log(`书库共 ${overview.total_books} 本，主题 ${overview.topics.length} 个，未归类 ${overview.uncategorized_books} 本：`);
for (const t of overview.topics) {
  console.log(`  ${t.topic_id} | ${t.name} | ${t.books} 本 | ${t.source}`);
}
const books = { books: overview.recent_books };
for (const b of books.books) {
  console.log(`  ${b.book_id} | 《${b.title}》${b.author ? `（${b.author}）` : ''} | ${b.type} | ${b.topic ?? '未归类'} | ${b.index_status}`);
}

const query = process.argv[2] ?? '这本书讲了什么';
const search = await call('search_library', { query, limit: 3 });
if (search) {
  console.log(`query「${search.query}」检索了 ${search.searched_books} 本，命中 ${search.passages.length} 段：`);
  for (const p of search.passages) {
    console.log(`  #${p.rank} ${p.book_title}${p.chapter ? ` · ${p.chapter}` : ''} | chunk=${p.chunk_id} | quotable=${p.quotable}`);
    console.log(`     ${p.text.slice(0, 80).replace(/\s+/g, ' ')}…`);
  }
  if (search.warning) console.log(`  warning: ${search.warning}`);

  const chunkId = search.passages[0]?.chunk_id;
  if (chunkId) {
    const context = await call('read_source_context', { chunk_id: chunkId });
    if (context) {
      console.log(`《${context.book_title}》${context.chapter ? ` · ${context.chapter}` : ''} ${context.position}`);
      console.log(`  ${context.text.slice(0, 160).replace(/\s+/g, ' ')}…${context.truncated ? '（已截断）' : ''}`);
    }
  }
}

const bookId = process.argv[3] ?? books.books[0]?.book_id;
if (bookId) {
  const excerpts = await call('read_excerpts', { book_id: bookId });
  if (excerpts) {
    console.log(`book_id=${bookId} ${excerpts.project_name ? `（项目「${excerpts.project_name}」）` : '（未找到承载画布的项目）'}`);
    console.log(`卡片 ${excerpts.total_cards ?? 0} 张：${excerpts.note ?? ''}`);
    for (const c of (excerpts.cards ?? []).slice(0, 3)) {
      console.log(`  ${c.id} | ${c.title} | ${c.text.slice(0, 60).replace(/\s+/g, ' ')}…`);
    }
  }
}

await client.close();
console.log('\n冒烟完成。');
