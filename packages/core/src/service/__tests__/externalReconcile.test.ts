/**
 * files.reconcile（架构 v2 · W2）：外部改动（访达、内置助手的 bash）之后服务里的对账——改名改链接、状态与原文位置跟着走、
 * 主题文件夹改名 / 删掉 / 新冒出来、主题介绍状态同步；同一批改动对第二次不重复做；老布局不做事。
 * 用真的临时目录，监听关掉（索引就是「改动之前」的那一份）。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { validateArgs } from '../../api/index.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient } from '../portClient.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';

let dataDir: string;
let wikiRoot: string;
let svc: KnowledgeService | null = null;

async function write(rel: string, text: string) {
  const abs = path.join(wikiRoot, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, text);
}
const read = (rel: string) => fs.readFile(path.join(wikiRoot, rel), 'utf8');
const exists = (rel: string) => fs.lstat(path.join(wikiRoot, rel)).then(() => true, () => false);

/** 盘上现在的文件与文件夹（改动之前列一次，当 known 交给对账） */
async function listing(): Promise<{ files: string[]; dirs: string[] }> {
  const files: string[] = [];
  const dirs: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await fs.readdir(path.join(wikiRoot, dir), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        dirs.push(rel);
        await walk(rel);
      } else files.push(rel);
    }
  };
  await walk('');
  return { files, dirs };
}

async function seedWiki() {
  await write('认知科学/主题.md', '---\nstatus: 未解答\n---\n研究注意力，见 [[工作记忆]]。\n');
  await write('认知科学/工作记忆.md', '---\ncreated_at: 2026-01-01\n---\n容量有限，见 [[注意力瓶颈]]。\n');
  await write('认知科学/注意力瓶颈.md', '---\ncreated_at: 2026-01-01\n---\n瓶颈理论。\n');
  await write('认知科学/某书.pdf', '%PDF-1.4');
  await write('写作方法/主题.md', '---\nstatus: 未解答\n---\n怎么写，参考 [[认知科学]]。\n');
  await write('写作方法/提纲.md', '---\ncreated_at: 2026-01-01\n---\n先列提纲。\n');
  await write('待整理/.gitkeep', '');
  await write('主题介绍.md', '# 主题介绍\n\n- [[认知科学]]（研究中）：注意力与记忆\n- [[写作方法]]（研究中）：写作\n');
}

function connect(s: KnowledgeService, origin: 'ui' | 'agent' = 'agent') {
  const [a, b] = memoryEndpointPair();
  s.server.connect(a, origin);
  const client = createPortApiClient({ origin, connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  return client;
}

async function start(): Promise<KnowledgeService> {
  svc = await startKnowledgeService({
    appVersion: '9.9.9',
    dataDir,
    dbFile: path.join(dataDir, 'app.db'),
    wikiIndex: { watch: false },
    contentMigrations: false,
  });
  return svc;
}

async function prepared(opts: { layoutV2?: boolean } = {}): Promise<KnowledgeService> {
  const first = await start();
  const db = first.repo.db;
  await db.execute("INSERT INTO settings (key, value) VALUES ('wiki_root', ?)", [wikiRoot]);
  if (opts.layoutV2 !== false) await db.execute('INSERT INTO settings (key, value) VALUES (?, ?)', [`wiki_layout_v2_done:${wikiRoot}`, '1']);
  await db.execute(
    "INSERT INTO books (id, file_path, title, created_at, format, rel_path) VALUES ('b1', ?, '某书', 0, 'pdf', '认知科学/某书.pdf')",
    [path.join(wikiRoot, '认知科学/某书.pdf')],
  );
  await db.execute("INSERT INTO topics (id, name, created_at, updated_at) VALUES ('t1', '认知科学', 0, 0)");
  await db.execute("INSERT INTO topics (id, name, created_at, updated_at) VALUES ('t2', '写作方法', 0, 0)");
  first.close();
  const s = await start();
  await s.wiki.ready;
  return s;
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-reconcile-'));
  wikiRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'svc-reconcile-root-')));
  await seedWiki();
});

afterEach(async () => {
  if (svc) {
    await svc.settle?.();
    svc.close();
  }
  svc = null;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  await fs.rm(wikiRoot, { recursive: true, force: true, maxRetries: 3 });
});

describe('files.reconcile', () => {
  it('外面改了页面名：[[旧名]] 改成新名，页面状态换键；同一批对第二次不重复做', async () => {
    const s = await prepared();
    const client = connect(s);
    // 先让这页有一行状态（助手写过）
    await client.call('pages.write', { rel: '认知科学/工作记忆.md', content: '---\ncreated_at: 2026-01-01\n---\n容量有限。\n', baseHash: null });
    const known = await listing();
    await fs.rename(path.join(wikiRoot, '认知科学/工作记忆.md'), path.join(wikiRoot, '认知科学/短时记忆.md'));

    const paths = ['认知科学/工作记忆.md', '认知科学/短时记忆.md'];
    const out = await client.call('files.reconcile', { paths, known });
    expect(out.moves).toEqual([{ from: '认知科学/工作记忆.md', to: '认知科学/短时记忆.md' }]);
    expect(out.renames).toEqual([{ from: '认知科学/工作记忆.md', to: '认知科学/短时记忆.md' }]);
    expect(out.rewritten).toContain('认知科学/主题.md');
    expect(await read('认知科学/主题.md')).toContain('[[短时记忆]]');
    const rows = await s.repo.db.select<Array<{ rel: string; edited_by_ai: number }>>(
      'SELECT rel, edited_by_ai FROM wiki_page_state WHERE root = ? AND rel LIKE ?',
      [wikiRoot, '认知科学/%记忆.md'],
    );
    expect(rows).toEqual([{ rel: '认知科学/短时记忆.md', edited_by_ai: 1 }]);

    // 界面稍后收到监听的同一批路径再来对一次：计划照样报，收尾不再做
    const again = await client.call('files.reconcile', { paths, known });
    expect(again.moves).toEqual(out.moves);
    expect(again.rewritten).toEqual([]);
  });

  it('外面把主题文件夹改了名：原文位置、分组表那一行、别处的 [[旧主题名]] 与主题介绍都跟上', async () => {
    const s = await prepared();
    const client = connect(s);
    const known = await listing();
    await fs.rename(path.join(wikiRoot, '认知科学'), path.join(wikiRoot, '认知心理学'));

    const out = await client.call('files.reconcile', { paths: ['认知科学', '认知心理学'], known });
    expect(out.moves).toEqual([{ from: '认知科学', to: '认知心理学' }]);
    expect(await read('写作方法/主题.md')).toContain('[[认知心理学]]');
    expect(await read('主题介绍.md')).toContain('[[认知心理学]]');
    const [book] = await s.repo.db.select<Array<{ rel_path: string }>>("SELECT rel_path FROM books WHERE id = 'b1'");
    expect(book.rel_path).toBe('认知心理学/某书.pdf');
    const [topic] = await s.repo.db.select<Array<{ name: string }>>("SELECT name FROM topics WHERE id = 't1'");
    expect(topic.name).toBe('认知心理学');
  });

  it('根下新冒出来的文件夹当成主题；整个没了的主题去掉主题介绍那一行与分组表那一行', async () => {
    const s = await prepared();
    const client = connect(s, 'ui');
    const known = await listing();
    await write('新主题/第一页.md', '---\ncreated_at: 2026-01-01\n---\n新的。\n');
    await fs.rm(path.join(wikiRoot, '写作方法'), { recursive: true });

    const out = await client.call('files.reconcile', { paths: ['新主题', '新主题/第一页.md', '写作方法'], known });
    expect(out.newTopics).toEqual(['新主题']);
    expect(out.removedTopics).toEqual(['写作方法']);
    expect(out.addedPages).toEqual(['新主题/第一页.md']);
    expect(await exists('新主题/主题.tiptap.json')).toBe(true);
    const intro = await read('主题介绍.md');
    expect(intro).toContain('[[新主题]]');
    expect(intro).not.toContain('[[写作方法]]');
    const names = (await s.repo.db.select<Array<{ name: string }>>('SELECT name FROM topics ORDER BY name')).map(r => r.name);
    expect(names).toContain('新主题');
    expect(names).not.toContain('写作方法');
  });

  it('主题介绍里改了状态：同步到主题页页头', async () => {
    const s = await prepared();
    const client = connect(s);
    const known = await listing();
    await write('主题介绍.md', '# 主题介绍\n\n- [[认知科学]]（阶段完成）：注意力与记忆\n- [[写作方法]]（研究中）：写作\n');

    const out = await client.call('files.reconcile', { paths: ['主题介绍.md'], known });
    expect(out.rewritten).toContain('认知科学/主题.md');
    expect(await read('认知科学/主题.md')).toMatch(/status: 已回答/);
  });

  it('老布局：不做事', async () => {
    const s = await prepared({ layoutV2: false });
    const client = connect(s);
    const known = await listing();
    await fs.rename(path.join(wikiRoot, '认知科学/工作记忆.md'), path.join(wikiRoot, '认知科学/短时记忆.md'));
    const out = await client.call('files.reconcile', { paths: ['认知科学/工作记忆.md', '认知科学/短时记忆.md'], known });
    expect(out.moves).toEqual([]);
    expect(await read('认知科学/主题.md')).toContain('[[工作记忆]]');
  });
});
