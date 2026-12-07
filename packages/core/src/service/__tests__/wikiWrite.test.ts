/**
 * 服务里的 wiki 写入命令（任务 14a）：pages.write 撞写防护（助手与用户同时改一页）、改名级联改链接、主题建 / 改名 / 删、
 * 文件挪 / 删、事务半路失败整批回滚。用真的临时目录（监听关掉：写入命令自己把改动推进索引）。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ApiError } from '../../api/protocol.js';
import { validateArgs, type ChangeMessage } from '../../api/index.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient } from '../portClient.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';
import { contentHash } from '../node/wikiIndex.js';
import { runWikiTxn, WikiConflictError } from '../node/wikiTxn.js';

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

async function seedWiki() {
  await write('认知科学/主题.md', '---\nstatus: 未解答\n---\n研究注意力，见 [[工作记忆]]。\n');
  await write('认知科学/工作记忆.md', '---\ncreated_at: 2026-01-01\n---\n容量有限，见 [[注意力瓶颈]]。\n');
  await write('认知科学/注意力瓶颈.md', '---\ncreated_at: 2026-01-01\n---\n瓶颈理论。\n');
  await write('认知科学/某书.pdf', '%PDF-1.4');
  await write('认知科学/某书 摘录.md', '---\ntype: excerpt\nbook_id: b1\n---\n原文一段\n');
  await write('写作方法/主题.md', '---\nstatus: 未解答\n---\n怎么写，参考 [[认知科学]]。\n');
  await write('待整理/.gitkeep', '');
  await write('主题介绍.md', '# 主题介绍\n\n- [[认知科学]]（研究中）：注意力与记忆\n- [[写作方法]]（研究中）：写作\n');
}

function connect(s: KnowledgeService, origin: 'ui' | 'mcp' | 'agent' = 'ui') {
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

async function prepared(): Promise<KnowledgeService> {
  const first = await start();
  const db = first.repo.db;
  await db.execute("INSERT INTO settings (key, value) VALUES ('wiki_root', ?)", [wikiRoot]);
  await db.execute('INSERT INTO settings (key, value) VALUES (?, ?)', [`wiki_layout_v2_done:${wikiRoot}`, '1']);
  await db.execute(
    "INSERT INTO books (id, file_path, title, created_at, format, rel_path) VALUES ('b1', ?, '某书', 0, 'pdf', '认知科学/某书.pdf')",
    [path.join(wikiRoot, '认知科学/某书.pdf')],
  );
  await db.execute("INSERT INTO topics (id, name, created_at, updated_at) VALUES ('t1', '认知科学', 0, 0)");
  first.close();
  const s = await start();
  await s.wiki.ready;
  return s;
}

async function stateOf(s: KnowledgeService, rel: string) {
  const rows = await s.repo.db.select<Array<{ last_seen_hash: string; edited_by_user: number; edited_by_ai: number }>>(
    'SELECT last_seen_hash, edited_by_user, edited_by_ai FROM wiki_page_state WHERE root = ? AND rel = ?',
    [wikiRoot, rel],
  );
  return rows[0] ?? null;
}

async function expectApiError(p: Promise<unknown>, code: string): Promise<ApiError> {
  try {
    await p;
  } catch (e) {
    expect((e as ApiError).code).toBe(code);
    return e as ApiError;
  }
  throw new Error(`应当失败（${code}）`);
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-write-'));
  wikiRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'svc-write-root-')));
  await seedWiki();
});

afterEach(async () => {
  svc?.close();
  svc = null;
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.rm(wikiRoot, { recursive: true, force: true });
});

describe('原文快照只读（R2，规范 r:08）', () => {
  it('助手写原文快照被拒，用户可以改；总结照常写', async () => {
    await write('认知科学/一篇文章.md', '---\ntype: source\nbook_id: b9\n---\n网页正文\n');
    const s = await prepared();
    const agent = connect(s, 'agent');
    const ui = connect(s, 'ui');
    const rel = '认知科学/一篇文章.md';
    const src = await agent.call('pages.read', { rel });
    const err = await expectApiError(
      agent.call('pages.write', { rel, content: `${src.content}助手加的\n`, baseHash: src.hash }),
      'precondition_failed',
    );
    expect(err.message).toContain('原文快照');
    expect(await read(rel)).toBe('---\ntype: source\nbook_id: b9\n---\n网页正文\n');

    await ui.call('pages.write', { rel, content: `${src.content}用户批注\n`, baseHash: src.hash, commit: false });
    expect(await read(rel)).toContain('用户批注');

    const page = await agent.call('pages.read', { rel: '认知科学/工作记忆.md' });
    await agent.call('pages.write', { rel: '认知科学/工作记忆.md', content: `${page.content}助手改的\n`, baseHash: page.hash });
  });
});

describe('pages.write 撞写防护', () => {
  it('助手与用户读到同一版、各自改：后写的那个被拒绝并得到提示，盘上留先写的', async () => {
    const s = await prepared();
    const ui = connect(s, 'ui');
    const agent = connect(s, 'agent');
    const rel = '认知科学/工作记忆.md';
    const [mine, theirs] = await Promise.all([ui.call('pages.read', { rel }), agent.call('pages.read', { rel })]);
    expect(mine.hash).toBe(theirs.hash);

    // 用户先存
    const userText = `${mine.content}用户补了一句。\n`;
    const saved = await ui.call('pages.write', { rel, content: userText, baseHash: mine.hash, commit: false });
    expect(saved.hash).toBe(contentHash(userText));

    // 助手拿着旧指纹写：拒绝，文字里说清楚怎么办
    const err = await expectApiError(
      agent.call('pages.write', { rel, content: `${theirs.content}助手改的。\n`, baseHash: theirs.hash }),
      'conflict',
    );
    expect(err.message).toContain('工作记忆.md');
    expect(err.message).toContain('重新读取');
    expect(await read(rel)).toBe(userText);

    // 助手重新读、再写：成功，记成 AI 编辑
    const again = await agent.call('pages.read', { rel });
    const agentText = `${again.content}助手改的。\n`;
    await agent.call('pages.write', { rel, content: agentText, baseHash: again.hash });
    expect(await read(rel)).toBe(agentText);
    const state = await stateOf(s, rel);
    expect(state).toMatchObject({ last_seen_hash: contentHash(agentText), edited_by_user: 1, edited_by_ai: 1 });

    // 反过来：编辑器的自动保存还拿着用户那一版的指纹 → 拒绝（界面据此出撞写提示条）
    await expectApiError(
      ui.call('pages.write', { rel, content: `${userText}又一句。\n`, baseHash: saved.hash, commit: false }),
      'conflict',
    );
    // 用户在提示条里选「保留我的」：baseHash 传 null 明知覆盖
    await ui.call('pages.write', { rel, content: `${userText}又一句。\n`, baseHash: null, commit: false });
    expect(await read(rel)).toBe(`${userText}又一句。\n`);
  });

  it('写完的变更批次记在发起方名下，索引立刻是新内容', async () => {
    const s = await prepared();
    const ui = connect(s, 'ui');
    const batches: ChangeMessage[] = [];
    ui.onChange((m) => batches.push(m));
    const rel = '认知科学/注意力瓶颈.md';
    const page = await ui.call('pages.read', { rel });
    await ui.call('pages.write', { rel, content: `${page.content}链到 [[工作记忆]]。\n`, baseHash: page.hash, commit: false });
    const batch = batches.find((m) => m.type === 'changes' && m.changes.some((c) => c.entity === 'page' && c.key === rel));
    expect(batch).toMatchObject({ origin: 'ui' });
    expect(batch && batch.type === 'changes' ? batch.requestId : null).not.toBeNull();
    expect(await ui.call('pages.backlinks', { rel: '认知科学/工作记忆.md' })).toContain(rel);
    expect((await stateOf(s, rel))?.edited_by_user).toBe(1);
  });
});

describe('改名、挪、删', () => {
  it('files.rename 改页面名：反链跟着改、页面状态换键、批次里是 move', async () => {
    const s = await prepared();
    const ui = connect(s, 'ui');
    const batches: ChangeMessage[] = [];
    ui.onChange((m) => batches.push(m));
    const old = '认知科学/注意力瓶颈.md';
    const before = await ui.call('pages.read', { rel: old });
    await ui.call('pages.write', { rel: old, content: `${before.content}补充。\n`, baseHash: before.hash, commit: false });

    const out = await ui.call('files.rename', { entry: { kind: 'page', rel: old }, newName: '瓶颈模型' });
    expect(out).toEqual({ rel: '认知科学/瓶颈模型.md', linkedPages: 1 });
    expect(await exists(old)).toBe(false);
    expect(await read('认知科学/工作记忆.md')).toContain('[[瓶颈模型]]');
    expect(await stateOf(s, old)).toBeNull();
    expect((await stateOf(s, '认知科学/瓶颈模型.md'))?.edited_by_user).toBe(1);
    const moved = batches.flatMap((m) => (m.type === 'changes' ? m.changes : [])).find((c) => c.entity === 'page' && c.op === 'move');
    expect(moved).toMatchObject({ from: old, key: '认知科学/瓶颈模型.md' });
  });

  it('topics.rename 新布局：文件夹换名、原文位置跟着走、全库 [[旧名]] 与主题介绍改掉、分组表那行改名', async () => {
    const s = await prepared();
    const ui = connect(s, 'ui');
    const out = await ui.call('topics.rename', { topic: { rel: '认知科学/主题.md', topicId: 't1' }, newName: '认知心理学' });
    expect(out.rel).toBe('认知心理学/主题.md');
    expect(await exists('认知科学')).toBe(false);
    expect(await exists('认知心理学/某书.pdf')).toBe(true);
    expect(await read('写作方法/主题.md')).toContain('[[认知心理学]]');
    expect(await read('主题介绍.md')).toContain('[[认知心理学]]');
    const [book] = await s.repo.db.select<Array<{ rel_path: string }>>("SELECT rel_path FROM books WHERE id = 'b1'");
    expect(book.rel_path).toBe('认知心理学/某书.pdf');
    const [topic] = await s.repo.db.select<Array<{ name: string }>>("SELECT name FROM topics WHERE id = 't1'");
    expect(topic.name).toBe('认知心理学');
    expect((await ui.call('topics.list', {})).map((t) => t.name).sort()).toEqual(['写作方法', '认知心理学']);
  });

  it('topics.create / setStatus / delete：资料回待整理，书留在库里', async () => {
    const s = await prepared();
    const ui = connect(s, 'ui');
    const created = await ui.call('topics.create', { name: '记忆术', status: '未解答', intro: '记东西的办法' });
    expect(created.rel).toBe('记忆术/主题.md');
    expect(await read('主题介绍.md')).toContain('[[记忆术]]');
    await ui.call('topics.setStatus', { rel: '记忆术/主题.md', status: '已回答' });
    expect((await ui.call('topics.get', { rel: '记忆术/主题.md' }))?.status).toBe('已回答');

    const del = await ui.call('topics.delete', { topic: { rel: '认知科学/主题.md', topicId: 't1' } });
    expect(del).toEqual({ removedPages: 2, booksToInbox: 1, booksHandedOver: 0 });
    expect(await exists('认知科学')).toBe(false);
    expect(await exists('待整理/某书.pdf')).toBe(true);
    expect(await exists('待整理/某书 摘录.md')).toBe(true);
    expect(await read('主题介绍.md')).not.toContain('[[认知科学]]');
    const [book] = await s.repo.db.select<Array<{ rel_path: string }>>("SELECT rel_path FROM books WHERE id = 'b1'");
    expect(book.rel_path).toBe('待整理/某书.pdf');
    expect(await s.repo.db.select("SELECT id FROM topics WHERE id = 't1'")).toEqual([]);
  });

  it('files.move 资料连摘录页一起挪；files.delete 文件夹不空要 withContents', async () => {
    const s = await prepared();
    const ui = connect(s, 'ui');
    await ui.call('files.mkdir', { dir: '写作方法', name: '素材' });
    const moved = await ui.call('files.move', { entries: [{ kind: 'book', rel: '认知科学/某书.pdf', bookId: 'b1' }], targetDir: '写作方法/素材' });
    expect(moved).toEqual([{ rel: '认知科学/某书.pdf', status: 'moved', to: '写作方法/素材/某书.pdf' }]);
    expect(await exists('写作方法/素材/某书 摘录.md')).toBe(true);
    await expectApiError(ui.call('files.mkdir', { dir: '写作方法', name: '素材' }), 'already_exists');

    const kept = await ui.call('files.delete', { entries: [{ kind: 'folder', rel: '写作方法/素材' }], withContents: false });
    expect(kept[0]).toMatchObject({ status: 'not_empty' });
    const gone = await ui.call('files.delete', { entries: [{ kind: 'folder', rel: '写作方法/素材' }], withContents: true });
    expect(gone.map((r) => r.status)).toEqual(['deleted', 'deleted']);
    expect(await exists('写作方法/素材')).toBe(false);
    // 资料没有别的主题在用：真删
    expect(await s.repo.db.select("SELECT id FROM books WHERE id = 'b1'")).toEqual([]);
  });
});

describe('事务', () => {
  it('提交点之前任何一步失败：已经做了的全部撤回', async () => {
    const s = await prepared();
    const rel = '认知科学/工作记忆.md';
    const before = await read(rel);
    const err = await runWikiTxn(s.intents, {
      root: wikiRoot,
      ops: [
        { op: 'write', rel, before, after: `${before}改了\n` },
        { op: 'mkdir', rel: '新文件夹' },
        // 盘上不是 before：撞写，整批回滚
        { op: 'write', rel: '认知科学/注意力瓶颈.md', before: '不是这个', after: 'x' },
      ],
      finish: [],
      moves: [],
      removed: [],
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WikiConflictError);
    expect(await read(rel)).toBe(before);
    expect(await exists('新文件夹')).toBe(false);
    expect(await s.intents.pendingCount()).toBe(0);
  });
});
