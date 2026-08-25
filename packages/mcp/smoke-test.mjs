/**
 * smoke-test.mjs — 对着**真实用户库**跑一遍只读工具（node smoke-test.mjs）。
 *
 * 不是单测（那些在 packages/core 里，跑内存库）：这一份验的是「app 关着的时候，
 * reading-mcp 从 stdio 连上来能不能真的把书、段落、卡片、大纲和画布状态取回去」——库路径、迁移、
 * 钥匙串、检索链路全都是真的。**只读，不写任何东西。**
 *
 * search_library 需要网络与向量化 Key；取不到时它会返回一句人话错误，本脚本原样打印
 * 并继续，不视为失败。
 *
 * revise_outline 是转发写工具，这里只验「app 不在跑时说的是不是人话」那条路径：入参故意
 * 缺 note，无论 app 开没开都在落库之前就被挡下来，一个字也写不进去。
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
if (tools.tools.length !== 9) throw new Error(`工具数量应为 9，实际为 ${tools.tools.length}`);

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

// ── 大纲两件工具 ────────────────────────────────────────────────────────────
// 库里绝大多数主题还没整理过大纲，read_outline 对它们要给一份空大纲 + 一句「还没有大纲」，
// 而不是把「查不到」当异常抛出来——那会让模型以为这个主题坏了。
const topicId = process.argv[4] ?? overview.topics[0]?.topic_id;
if (topicId) {
  const outline = await call('read_outline', { topic_id: topicId });
  if (outline) {
    const c = outline.counts;
    console.log(`主题「${outline.topic}」大纲：议题 ${c.issues} / 观点 ${c.claims} / 材料 ${c.materials} / 链接 ${c.links}`);
    console.log(`  版本：${outline.version ? `第 ${outline.version.seq} 版（${outline.version.author}）${outline.version.note}` : '尚无版本'}`);
    if (outline.outline.length === 0) console.log(`  ${outline.note}`);
    for (const issue of outline.outline.slice(0, 3)) {
      console.log(`  ${issue.node_id} | ${issue.text}（${issue.claims.length} 个观点）`);
      for (const claim of issue.claims.slice(0, 2)) {
        console.log(`    ${claim.node_id} | ${claim.text.slice(0, 60)} | 材料 ${claim.materials.length} 条`);
      }
    }
    if (outline.outline.length > 0) {
      const presentation = await call('inspect_canvas_presentation', { topic_id: topicId });
      if (presentation) {
        console.log(`  画布版本：${presentation.state.presentation_version ?? '尚未呈现'} | 空画布：${presentation.state.is_empty}`);
        console.log(`  可用模板 ${presentation.catalog.templates.length} / 组件 ${presentation.catalog.components.length}`);
      }
    }
  }
}

// 主题 id 抄错是常态：报错里得说清 topic_id 该从哪儿来，不能只回一句「找不到」
await callForError('read_outline', { topic_id: '__smoke_不存在的主题__' });

// 转发写工具：app 没开时说人话（app 开着则是「缺 note」那句），两条都在落库之前
await callForError('revise_outline', {
  topic_id: '__smoke_不存在的主题__',
  ops: [{ op: 'add', parent_id: null, text: '冒烟不该写进任何库' }],
});

await client.close();
console.log('\n冒烟完成。');
