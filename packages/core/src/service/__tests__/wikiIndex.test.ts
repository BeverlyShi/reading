/**
 * 服务里的 wiki 索引（任务 9a）：无头启动建好索引、查询结果与变更批次都合契约 schema、外部改盘按页增量推批次。
 * 用真的临时目录 + 真的文件监听（防抖改短）。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Value } from 'typebox/value';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ChangeBatch, Resync, SERVICE_OPS, validateArgs, type ChangeMessage } from '../../api/index.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient } from '../portClient.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';
import { contentHash, reviewStateOf } from '../node/wikiIndex.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dataDir: string;
let wikiRoot: string;
let svc: KnowledgeService | null = null;

const topicDoc = (intro: string, links: string[] = []) =>
  JSON.stringify({
    format: 'reading-topic',
    version: 1,
    head: '---\nstatus: 部分回答\n---\n',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: intro },
            ...links.map((l) => ({ type: 'wikiLink', attrs: { raw: `[[${l}]]`, target: l, alias: null, blockId: null } })),
          ],
        },
      ],
    },
  });

async function write(rel: string, text: string) {
  const abs = path.join(wikiRoot, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, text);
}

async function seedWiki() {
  await write('认知科学/主题.tiptap.json', topicDoc('研究注意力。', ['工作记忆']));
  await write('认知科学/工作记忆.md', '工作记忆容量有限，见 [[注意力瓶颈]]。\n');
  await write('认知科学/注意力瓶颈.md', '---\ncreated_at: 2026-01-01\n---\n瓶颈理论。[[不存在的页]]\n');
  await write('认知科学/某书 摘录.md', '---\ntype: excerpt\nbook_id: b1\n---\n原文一段 [[book:b1?pos=x]] ^abc123\n');
  await write('认知科学/另一本 引用.md', '---\ntype: source-ref\nbook_id: b2\n---\n');
  await write('认知科学/某书.pdf', '%PDF-1.4');
  await write('写作方法/主题.md', '---\nstatus: 未解答\n---\n怎么写。\n');
  await write('主题介绍.md', '# 主题介绍\n\n- [[认知科学]]（研究中）：注意力与记忆\n');
}

function connect(s: KnowledgeService, origin: 'ui' | 'mcp' | 'agent' = 'ui') {
  const [a, b] = memoryEndpointPair();
  s.server.connect(a, origin);
  const client = createPortApiClient({ origin, connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  return client;
}

async function start(wikiIndex: { watch?: boolean; watchDebounceMs?: number } = { watchDebounceMs: 30 }): Promise<KnowledgeService> {
  svc = await startKnowledgeService({
    appVersion: '9.9.9',
    dataDir,
    dbFile: path.join(dataDir, 'app.db'),
    wikiIndex,
  });
  return svc;
}

/** 等到 pred 为真（监听有防抖，变化到达要等一会儿） */
async function until(pred: () => boolean, ms = 3000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('等超时');
    await sleep(20);
  }
}

function checkResult(op: keyof typeof SERVICE_OPS, value: unknown) {
  const schema = SERVICE_OPS[op].result;
  const ok = Value.Check(schema, value);
  if (!ok) throw new Error(`${op} 结果不合 schema：${JSON.stringify([...Value.Errors(schema, value)].slice(0, 3))}`);
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-wiki-'));
  wikiRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'svc-wiki-root-')));
  await seedWiki();
});

afterEach(async () => {
  // 后台的内容迁移会先打 git 回滚点：等它跑完再删目录，否则 git 还在写 .git/objects
  await svc?.migrator.idle();
  svc?.close();
  svc = null;
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.rm(wikiRoot, { recursive: true, force: true });
});

/** 第一次起服务、登记 wiki 根与两本书，关掉；返回之后无头再起的服务 */
async function prepared(wikiIndex?: { watch?: boolean; watchDebounceMs?: number }): Promise<KnowledgeService> {
  const first = await start();
  await first.repo.db.execute("INSERT INTO settings (key, value) VALUES ('wiki_root', ?)", [wikiRoot]);
  await first.repo.db.execute(
    "INSERT INTO books (id, file_path, title, created_at, format, rel_path) VALUES ('b1', ?, '某书', 0, 'pdf', '认知科学/某书.pdf'), ('b2', '/x/b2', '另一本', 0, 'pdf', '待整理/另一本.pdf')",
    [path.join(wikiRoot, '认知科学/某书.pdf')],
  );
  await first.repo.db.execute("INSERT INTO topics (id, name, created_at, updated_at) VALUES ('t1', '认知科学', 0, 0)");
  first.close();
  // 无头：不连任何客户端，索引照样建
  const s = await start(wikiIndex);
  await s.wiki.ready;
  return s;
}

describe('无头启动建索引', () => {
  it('不连客户端也建好索引；查询结果合契约 schema', async () => {
    const s = await prepared();
    const client = connect(s);
    const snap = await client.call('pages.snapshot', {});
    checkResult('pages.snapshot', snap);
    expect(snap.pages.map((p) => p.rel).sort()).toEqual([
      '写作方法/主题.md',
      '认知科学/主题.md',
      '认知科学/注意力瓶颈.md',
      '认知科学/工作记忆.md',
      '认知科学/某书 摘录.md',
    ].sort());

    const topic = await client.call('pages.get', { rel: '认知科学/主题.md' });
    checkResult('pages.get', topic);
    expect(topic).toMatchObject({ type: 'question', title: '认知科学', status: '部分回答', bookIds: ['b1', 'b2'], summary: '研究注意力。工作记忆' });
    expect(topic!.outLinks).toEqual(['认知科学/工作记忆.md']);
    // 主题文件读到的是原生 JSON：指纹按它算（与界面 hashContent(readFile) 同一口径）
    const read = await client.call('pages.read', { rel: '认知科学/主题.md' });
    checkResult('pages.read', read);
    expect(read.hash).toBe(contentHash(topicDoc('研究注意力。', ['工作记忆'])));
    expect(topic!.hash).toBe(read.hash);

    const bottleneck = await client.call('pages.get', { rel: '认知科学/注意力瓶颈.md' });
    expect(bottleneck).toMatchObject({ type: 'output', topic: '认知科学', danglingLinks: ['不存在的页'], createdAt: '2026-01-01' });
    expect(await client.call('pages.backlinks', { rel: '认知科学/注意力瓶颈.md' })).toEqual(['认知科学/工作记忆.md']);

    const list = await client.call('pages.list', { bookId: 'b1' });
    checkResult('pages.list', list);
    expect(list.map((p) => p.rel).sort()).toEqual(['认知科学/主题.md', '认知科学/某书 摘录.md']);
    expect((await client.call('pages.list', { type: 'output', topic: '认知科学' })).map((p) => p.title).sort()).toEqual(['工作记忆', '注意力瓶颈']);
    expect((await client.call('pages.list', { dir: '写作方法' })).map((p) => p.rel)).toEqual(['写作方法/主题.md']);

    const names = await client.call('pages.nameIndex', {});
    checkResult('pages.nameIndex', names);
    expect(names.find((n) => n.name === '工作记忆')?.rels).toEqual(['认知科学/工作记忆.md']);

    const topics = await client.call('topics.list', {});
    checkResult('topics.list', topics);
    expect(topics.find((t) => t.name === '认知科学')).toMatchObject({
      rel: '认知科学/主题.md', dir: '认知科学', topicId: 't1', status: '部分回答', intro: '注意力与记忆',
    });
    const ofBook = await client.call('topics.ofBook', { bookId: 'b2' });
    checkResult('topics.ofBook', ofBook);
    expect(ofBook).toEqual({ home: null, aliases: [{ rel: '认知科学/主题.md', topicId: 't1' }] });
    const ofBooks = await client.call('topics.ofBooks', {});
    checkResult('topics.ofBooks', ofBooks);
    expect(ofBooks).toEqual({ b1: '认知科学/主题.md', b2: null });
    expect(await client.call('topics.intro', {})).toContain('注意力与记忆');
    const summaries = await client.call('topics.summaries', {});
    expect(summaries.map((x) => x.title).sort()).toEqual(['工作记忆', '注意力瓶颈']);
    expect(await client.call('files.aliases', {})).toEqual([{ rel: '认知科学/另一本 引用.md', bookId: 'b2' }]);
    await expect(client.call('pages.read', { rel: '认知科学/没有.md' })).rejects.toMatchObject({ code: 'not_found' });
    // 外部客户端也能查
    expect((await connect(s, 'mcp').call('pages.snapshot', {})).pages).toHaveLength(5);
  });
});

describe('外部改盘 → 按页增量的变更批次', () => {
  it('改一页、删一页、建主题、挪原文：批次合 schema，seq 连续', async () => {
    const s = await prepared();
    const client = connect(s);
    const ack = await client.ready();
    const seen: ChangeMessage[] = [];
    client.onChange((m) => seen.push(m));
    const batches = () => seen.filter((m): m is ChangeBatch => m.type === 'changes');
    const all = () => batches().flatMap((b) => b.changes);

    // 1. 改一页：加一条链接 → 这一页 upsert + 被链接页的反链 upsert
    await write('认知科学/注意力瓶颈.md', '---\ncreated_at: 2026-01-01\n---\n瓶颈理论。[[不存在的页]] 另见 [[工作记忆]]\n');
    await until(() => all().some((c) => c.entity === 'backlinks' && c.key === '认知科学/工作记忆.md'));
    const up = all().find((c) => c.entity === 'page' && c.key === '认知科学/注意力瓶颈.md');
    expect(up).toMatchObject({ op: 'upsert', data: { version: 1, outLinks: ['认知科学/工作记忆.md'] } });
    const bl = all().find((c) => c.entity === 'backlinks' && c.key === '认知科学/工作记忆.md');
    expect(bl).toMatchObject({ data: ['认知科学/主题.md', '认知科学/注意力瓶颈.md'] });
    // 没变的页不推
    expect(all().some((c) => c.entity === 'page' && c.key === '写作方法/主题.md')).toBe(false);

    // 2. 删一页 → remove + 反链变化
    await fs.rm(path.join(wikiRoot, '认知科学/工作记忆.md'));
    await until(() => all().some((c) => c.entity === 'page' && c.op === 'remove' && c.key === '认知科学/工作记忆.md'));
    await until(() => all().some((c) => c.entity === 'backlinks' && c.key === '认知科学/注意力瓶颈.md' && c.data.length === 0));
    expect(await client.call('pages.get', { rel: '认知科学/工作记忆.md' })).toBeNull();

    // 3. 新建主题文件夹（主题文件 + 一页）→ 对账：topic upsert + 两页 upsert
    await write('城市规划/主题.md', '---\nstatus: 未解答\n---\n城市。\n');
    await write('城市规划/街道.md', '街道。\n');
    await until(() => all().some((c) => c.entity === 'page' && c.key === '城市规划/街道.md'));
    expect(all().some((c) => c.entity === 'topic' && c.op === 'upsert' && c.key === '城市规划/主题.md')).toBe(true);
    expect(await client.call('pages.get', { rel: '城市规划/街道.md' })).toMatchObject({ topic: '城市规划', type: 'output' });

    // 4. 整个主题文件夹删掉 → 里面的页 remove、主题 remove
    await fs.rm(path.join(wikiRoot, '写作方法'), { recursive: true });
    await until(() => all().some((c) => c.entity === 'topic' && c.op === 'remove' && c.key === '写作方法/主题.md'));

    // 5. 原文挪了位置（服务里书库的写改了 rel_path 并通知索引，同 books.patch / x.shell.* 的接法）→ 主题页的 bookIds 变
    await s.repo.db.execute("UPDATE books SET rel_path = '城市规划/某书.pdf' WHERE id = 'b1'");
    s.wiki.noteDbWrite('UPDATE books SET rel_path = ?', []);
    await until(() => all().some((c) => c.entity === 'page' && c.key === '城市规划/主题.md' && c.op === 'upsert' && c.data.bookIds.includes('b1')));

    // 全部批次合 schema、seq 连续、发起方是 watcher
    let seq = ack.seq;
    for (const m of seen) {
      expect(m.seq).toBe(seq + 1);
      seq = m.seq;
      if (m.type === 'changes') {
        expect(Value.Check(ChangeBatch, m)).toBe(true);
        expect(m.origin).toBe('watcher');
        expect(m.requestId).toBeNull();
      } else {
        expect(Value.Check(Resync, m)).toBe(true);
      }
    }
    // 快照与增量一致
    const snap = await client.call('pages.snapshot', {});
    expect(snap.seq).toBe(seq);
    expect(snap.pages.map((p) => p.rel).sort()).toEqual(['城市规划/主题.md', '城市规划/街道.md', '认知科学/主题.md', '认知科学/注意力瓶颈.md', '认知科学/某书 摘录.md'].sort());
  });

  it('system.setWikiRoot 换根：重建后发 resync(all)，再发设置变更', async () => {
    const s = await prepared();
    const other = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'svc-wiki-other-')));
    try {
      await fs.mkdir(path.join(other, '新主题'));
      await fs.writeFile(path.join(other, '新主题/主题.md'), '---\nstatus: 已回答\n---\n');
      const client = connect(s);
      const seen: ChangeMessage[] = [];
      client.onChange((m) => seen.push(m));
      await client.call('system.setWikiRoot', { path: other });
      await sleep(10);
      expect(seen.map((m) => m.type)).toEqual(['resync', 'changes']);
      expect(seen[0]).toMatchObject({ scope: 'all' });
      expect((await client.call('pages.snapshot', {})).pages.map((p) => p.rel)).toEqual(['新主题/主题.md']);
      expect(await client.call('settings.get', { key: 'wiki_root' })).toBe(other);
      await expect(connect(s, 'mcp').call('system.setWikiRoot', { path: other })).rejects.toMatchObject({ code: 'forbidden' });
    } finally {
      // 换根会给新根排一轮内容迁移（先打 git 回滚点）：等它跑完再删
      await s.migrator.idle();
      await fs.rm(other, { recursive: true, force: true });
    }
  });
});

describe('给界面用的（任务 9b）', () => {
  it('快照带根与替身；pages.refresh 不等监听，返回时批次已经到了', async () => {
    const s = await prepared({ watch: false });
    const client = connect(s);
    await client.ready();
    const snap = await client.call('pages.snapshot', {});
    checkResult('pages.snapshot', snap);
    expect(snap.root).toBe(wikiRoot);
    expect(snap.sources).toEqual([{ rel: '认知科学/另一本 引用.md', kind: 'ref', bookId: 'b2' }]);

    const seen: ChangeMessage[] = [];
    client.onChange((m) => seen.push(m));
    const all = () => seen.flatMap((m) => (m.type === 'changes' ? m.changes : []));
    // 监听关着：不调 pages.refresh 就永远看不到
    await write('认知科学/新页.md', '新的一页 [[工作记忆]]\n');
    await write('认知科学/又一本 引用.md', '---\ntype: source-ref\nbook_id: b1\n---\n');
    const res = await client.call('pages.refresh', { rels: ['认知科学/新页.md', '认知科学/又一本 引用.md'] });
    checkResult('pages.refresh', res);
    expect(all().find((c) => c.entity === 'page' && c.key === '认知科学/新页.md')).toMatchObject({ op: 'upsert' });
    expect(all().find((c) => c.entity === 'source' && c.key === '认知科学/又一本 引用.md')).toMatchObject({
      op: 'upsert', data: { kind: 'ref', bookId: 'b1' },
    });
    expect(res.seq).toBe(seen[seen.length - 1].seq);
    for (const m of seen) expect(Value.Check(ChangeBatch, m)).toBe(true);

    // 不给 rels：整库按修改时间对账（删掉的页也认得）
    await fs.rm(path.join(wikiRoot, '认知科学/新页.md'));
    await client.call('pages.refresh', {});
    expect(all().some((c) => c.entity === 'page' && c.op === 'remove' && c.key === '认知科学/新页.md')).toBe(true);
  });

  it('文件监听的原始路径先于页面变更推出（wikiFs）', async () => {
    const s = await prepared();
    const client = connect(s);
    await client.ready();
    const seen: ChangeMessage[] = [];
    client.onChange((m) => seen.push(m));
    const all = () => seen.flatMap((m) => (m.type === 'changes' ? m.changes : []));
    await write('认知科学/外部新页.md', '外部 agent 写的\n');
    await until(() => all().some((c) => c.entity === 'page' && c.key === '认知科学/外部新页.md'));
    const fsAt = all().findIndex((c) => c.entity === 'wikiFs');
    const pageAt = all().findIndex((c) => c.entity === 'page' && c.key === '认知科学/外部新页.md');
    expect(fsAt).toBeGreaterThanOrEqual(0);
    expect(fsAt).toBeLessThan(pageAt);
    expect(all()[fsAt]).toMatchObject({ key: wikiRoot, resync: false, paths: expect.arrayContaining(['认知科学/外部新页.md']) });
  });

  it('编辑者对账在服务里做：没人认领的改动算用户、助手一轮在跑时算 AI；用户写过、指纹没变的补审查快照', async () => {
    const s = await prepared({ watch: false });
    const client = connect(s);
    await client.ready();
    type Row = { rel: string; last_seen_hash: string; edited_by_user: number; edited_by_ai: number; review_snapshot: string | null };
    const row = async (rel: string) =>
      (await s.repo.db.select<Row[]>('SELECT rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot FROM wiki_page_state WHERE root = ? AND rel = ?', [wikiRoot, rel]))[0];
    // 冷启动建索引时已对过账：seed 的页都是「凭空出现」的，没有助手在跑，算用户在别处写的（W3 · 待定 ①）
    expect(await row('认知科学/工作记忆.md')).toMatchObject({ edited_by_ai: 0, edited_by_user: 1 });
    expect((await client.call('pages.get', { rel: '认知科学/工作记忆.md' }))?.editedBy).toEqual({ user: true, ai: false });

    // 用户在 app 里写过（指纹 = 盘上这一版）、还没有审查快照：补成快照，不算 AI 改
    const text = '用户自己写的。\n';
    await write('认知科学/用户页.md', text);
    await s.repo.db.execute(
      'INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, updated_at) VALUES (?, ?, ?, 1, 0, 0)',
      [wikiRoot, '认知科学/用户页.md', contentHash(text)],
    );
    await client.call('pages.refresh', { rels: ['认知科学/用户页.md'] });
    expect(await row('认知科学/用户页.md')).toMatchObject({ edited_by_user: 1, edited_by_ai: 0, review_snapshot: text });

    // 没有助手在跑时外部改了它：算用户改的，快照跟上
    await write('认知科学/用户页.md', '用户在别的编辑器里改了。\n');
    await client.call('pages.refresh', { rels: ['认知科学/用户页.md'] });
    expect(await row('认知科学/用户页.md')).toMatchObject({ edited_by_user: 1, edited_by_ai: 0, review_snapshot: '用户在别的编辑器里改了。\n' });

    // 助手一轮在跑时外部改了它（bash）：打 AI 标，快照留着（审查才有得比）
    const agent = connect(s, 'agent');
    await agent.call('checkpoints.begin', { prompt: '用 bash 改' });
    await write('认知科学/用户页.md', '被 agent 改了。\n');
    await client.call('pages.refresh', { rels: ['认知科学/用户页.md'] });
    expect(await row('认知科学/用户页.md')).toMatchObject({ edited_by_user: 1, edited_by_ai: 1, review_snapshot: '用户在别的编辑器里改了。\n' });
    const page = await client.call('pages.get', { rel: '认知科学/用户页.md' });
    expect(page).toMatchObject({ editedBy: { user: true, ai: true }, review: 'dirty' });
  });
});

describe('审查状态', () => {
  // 口径是 core 的审查引擎（任务 14 起界面与服务同一份）：块 id、空行数量、页头不算改动；行尾空白算（与界面一致）
  it('用户写过、快照与正文不同才 dirty；只差块 id / 空行 / 页头算 clean', () => {
    const row = { editedByUser: true, editedByAi: true, reviewSnapshot: '---\nstatus: 未解答\n---\n第一段 ^abc123\n\n\n第二段\n' };
    expect(reviewStateOf('output', row, '---\nstatus: 已回答\n---\n第一段\n\n第二段\n')).toBe('clean');
    expect(reviewStateOf('output', row, '---\nstatus: 未解答\n---\n第一段\n\n第二段改了\n')).toBe('dirty');
    expect(reviewStateOf('excerpt', row, '别的')).toBe('clean');
    expect(reviewStateOf('output', { ...row, editedByUser: false }, '别的')).toBe('clean');
    expect(reviewStateOf('output', { ...row, reviewSnapshot: null }, '别的')).toBe('clean');
  });
});
