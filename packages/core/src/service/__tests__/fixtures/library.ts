/**
 * 体检与杀进程测试共用的固定测试库：两个主题文件夹（都有分组表行）、三份资料（各带分块 / 全文检索 / 向量）、
 * 页面状态行、一个替身，wiki 目录 git 干净。体检在它上面应当零报告。
 *
 *   认知科学/主题.md          t1        写作方法/主题.md      t2
 *   认知科学/工作记忆.md       ← [[注意力瓶颈]]   写作方法/草稿.md  ← [[工作记忆]]
 *   认知科学/注意力瓶颈.md                     写作方法/某书 引用.md（替身 → b1）
 *   认知科学/笔记/读书笔记.md
 *   认知科学/某书.pdf  b1  + 某书 摘录.md
 *   待整理/另一本.pdf  b2     待整理/第三本.pdf  b3
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { validateArgs } from '../../../api/index.js';
import { writeChapterPhase1 } from '../../../commands/index.js';
import { writeChunkEmbeddingsBatch } from '../../../vector/index.js';
import { wikiCommit } from '../../../wiki/index.js';
import { memoryEndpointPair } from '../../endpoint.js';
import { createPortApiClient, type PortApiClient } from '../../portClient.js';
import { startKnowledgeService, type KnowledgeService, type KnowledgeServiceOptions } from '../../node/runtime.js';

export const BOOKS = [
  { id: 'b1', title: '某书', rel: '认知科学/某书.pdf' },
  { id: 'b2', title: '另一本', rel: '待整理/另一本.pdf' },
  { id: 'b3', title: '第三本', rel: '待整理/第三本.pdf' },
] as const;

export function serviceOptions(dataDir: string): KnowledgeServiceOptions {
  return {
    appVersion: '9.9.9',
    dataDir,
    dbFile: path.join(dataDir, 'app.db'),
    wikiIndex: { watch: false },
    contentMigrations: false,
    doctor: false,
  };
}

export function connect(s: KnowledgeService, origin: 'ui' | 'mcp' | 'agent' = 'ui'): PortApiClient {
  const [a, b] = memoryEndpointPair();
  s.server.connect(a, origin);
  const client = createPortApiClient({ origin, connectTimeoutMs: 2000, validate: validateArgs });
  client.attach(b);
  return client;
}

async function write(root: string, rel: string, text: string) {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, text);
}

async function seedChunks(s: KnowledgeService, bookId: string): Promise<void> {
  const chapterId = `${bookId}-c1`;
  const paragraphs = [0, 1, 2].map((seq) => ({
    id: `${bookId}-p${seq}`,
    bookId,
    chapterChunkId: chapterId,
    text: `第 ${seq} 段：注意力与工作记忆的关系`,
    charCount: 16,
    seq,
  }));
  await s.repo.exclusive((ex) =>
    writeChapterPhase1(ex, { id: chapterId, bookId, chapterHref: 'ch1', charCount: 48, summaryOrder: 0 }, paragraphs, []),
  );
  await s.repo.exclusive((ex) =>
    writeChunkEmbeddingsBatch(
      ex,
      paragraphs.map((p) => ({ chunkId: p.id, bookId, embedding: [0.1, 0.2, 0.3, 0.4], dim: 4, model: 'test', createdAt: 0 })),
    ),
  );
}

/** 在 dataDir / wikiRoot（realpath 过的空目录）里铺好固定测试库，返回时服务已关 */
export async function seedLibrary(dataDir: string, wikiRoot: string): Promise<void> {
  await write(wikiRoot, '认知科学/主题.md', '---\nstatus: 未解答\n---\n研究注意力，见 [[工作记忆]]。\n');
  await write(wikiRoot, '认知科学/工作记忆.md', '---\ncreated_at: 2026-01-01\n---\n容量有限，见 [[注意力瓶颈]]。\n');
  await write(wikiRoot, '认知科学/注意力瓶颈.md', '---\ncreated_at: 2026-01-01\n---\n瓶颈理论。\n');
  await write(wikiRoot, '认知科学/笔记/读书笔记.md', '---\ncreated_at: 2026-01-01\n---\n读 [[某书]] 的笔记。\n');
  await write(wikiRoot, '认知科学/某书.pdf', '%PDF-1.4 b1');
  await write(wikiRoot, '认知科学/某书 摘录.md', '---\ntype: excerpt\nbook_id: b1\n---\n原文一段\n');
  await write(wikiRoot, '写作方法/主题.md', '---\nstatus: 未解答\n---\n怎么写，参考 [[认知科学]]。\n');
  await write(wikiRoot, '写作方法/草稿.md', '---\ncreated_at: 2026-01-01\n---\n先想清楚 [[工作记忆]] 的限制。\n');
  await write(wikiRoot, '待整理/另一本.pdf', '%PDF-1.4 b2');
  await write(wikiRoot, '待整理/第三本.pdf', '%PDF-1.4 b3');
  await write(wikiRoot, '主题介绍.md', '# 主题介绍\n\n- [[认知科学]]（研究中）：注意力与记忆\n- [[写作方法]]（研究中）：写作\n');

  const first = await startKnowledgeService(serviceOptions(dataDir));
  const db = first.repo.db;
  await db.execute("INSERT INTO settings (key, value) VALUES ('wiki_root', ?)", [wikiRoot]);
  await db.execute('INSERT INTO settings (key, value) VALUES (?, ?)', [`wiki_layout_v2_done:${wikiRoot}`, '1']);
  for (const b of BOOKS) {
    await db.execute("INSERT INTO books (id, file_path, title, created_at, format, rel_path) VALUES (?, ?, ?, 0, 'pdf', ?)", [
      b.id,
      path.join(wikiRoot, b.rel),
      b.title,
      b.rel,
    ]);
  }
  await db.execute("INSERT INTO topics (id, name, created_at, updated_at) VALUES ('t1', '认知科学', 0, 0)");
  await db.execute("INSERT INTO topics (id, name, created_at, updated_at) VALUES ('t2', '写作方法', 0, 0)");
  for (const b of BOOKS) await seedChunks(first, b.id);
  first.close();

  // 重启让索引带上设置，再经写入命令铺页面状态与替身（和真实使用同一条路）
  const s = await startKnowledgeService(serviceOptions(dataDir));
  await s.wiki.ready;
  const ui = connect(s);
  const page = await ui.call('pages.read', { rel: '认知科学/工作记忆.md' });
  await ui.call('pages.write', { rel: '认知科学/工作记忆.md', content: `${page.content}用户补了一句。\n`, baseHash: page.hash });
  const draft = await ui.call('pages.read', { rel: '写作方法/草稿.md' });
  await ui.call('pages.write', { rel: '写作方法/草稿.md', content: `${draft.content}再补一句。\n`, baseHash: draft.hash });
  await ui.call('files.addAliases', { bookIds: ['b1'], destDir: '写作方法' });
  await wikiCommit(wikiRoot, null, 'seed');
  s.close();
}
