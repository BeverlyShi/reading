/**
 * 助手每轮检查点（W3）：一轮里助手的写入合成一个提交；撤销逐文件核对、被改过的列出来（force 照样恢复）、挪动挪回；
 * 撤销可以再撤销；监听认出的没人认领的改动，有一轮在跑算 AI，否则算用户。用真的临时目录与 git。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { validateArgs } from '../../api/index.js';
import { ApiError } from '../../api/protocol.js';
import { gitEnv } from '../../wiki/index.js';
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
const git = (...args: string[]) => execFileSync('git', args, { cwd: wikiRoot, env: gitEnv() }).toString().trim();

function connect(s: KnowledgeService, origin: 'ui' | 'agent') {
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
  await first.repo.db.execute("INSERT INTO settings (key, value) VALUES ('wiki_root', ?)", [wikiRoot]);
  await first.repo.db.execute('INSERT INTO settings (key, value) VALUES (?, ?)', [`wiki_layout_v2_done:${wikiRoot}`, '1']);
  await first.settle();
  first.close();
  const s = await start();
  await s.wiki.ready;
  return s;
}

async function stateOf(s: KnowledgeService, rel: string) {
  const rows = await s.repo.db.select<Array<{ edited_by_user: number; edited_by_ai: number }>>(
    'SELECT edited_by_user, edited_by_ai FROM wiki_page_state WHERE root = ? AND rel = ?',
    [wikiRoot, rel],
  );
  return rows[0] ?? null;
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-cp-'));
  wikiRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'svc-cp-root-')));
  await write('认知科学/主题.md', '---\nstatus: 未解答\n---\n研究注意力，见 [[工作记忆]]。\n');
  await write('认知科学/工作记忆.md', '---\ncreated_at: 2026-01-01\n---\n容量有限。\n');
  await write('写作方法/主题.md', '---\nstatus: 未解答\n---\n怎么写。\n');
  await write('待整理/.gitkeep', '');
});

afterEach(async () => {
  await svc?.settle();
  svc?.close();
  svc = null;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  await fs.rm(wikiRoot, { recursive: true, force: true, maxRetries: 3 });
});

describe('助手每轮检查点', () => {
  it('一轮里的写入合成一个提交；撤销恢复、再撤销回来', async () => {
    const s = await prepared();
    const agent = connect(s, 'agent');
    const ui = connect(s, 'ui');
    const { id, undoable } = await agent.call('checkpoints.begin', { sessionId: 's1', prompt: '帮我把工作记忆这一页补充一下，再新建一页讲注意力瓶颈的总结' });
    expect(undoable).toBe(true);
    const commitsBefore = Number(git('rev-list', '--count', 'HEAD'));

    const page = await agent.call('pages.read', { rel: '认知科学/工作记忆.md' });
    await agent.call('pages.write', { rel: '认知科学/工作记忆.md', content: `${page.content}助手补的。\n`, baseHash: page.hash });
    await agent.call('pages.write', { rel: '认知科学/注意力瓶颈.md', content: '瓶颈理论。\n', baseHash: null });
    expect(Number(git('rev-list', '--count', 'HEAD'))).toBe(commitsBefore);

    const end = await agent.call('checkpoints.end', { id });
    expect(end.files).toEqual(['认知科学/工作记忆.md', '认知科学/注意力瓶颈.md']);
    expect(end.undoable).toBe(true);
    expect(git('log', '-1', '--format=%s')).toBe('助手：帮我把工作记忆这一页补充一下，再新建一页讲注意力瓶颈的总结');
    expect(Number(git('rev-list', '--count', 'HEAD'))).toBe(commitsBefore + 1);

    const undo = await ui.call('checkpoints.undo', { id });
    expect(undo.conflicts).toEqual([]);
    expect(undo.restored.sort()).toEqual(['认知科学/工作记忆.md', '认知科学/注意力瓶颈.md']);
    expect(await read('认知科学/工作记忆.md')).toBe('---\ncreated_at: 2026-01-01\n---\n容量有限。\n');
    expect(await exists('认知科学/注意力瓶颈.md')).toBe(false);
    await expect(ui.call('checkpoints.undo', { id })).rejects.toBeInstanceOf(ApiError);

    // 撤销的撤销：助手那一版回来
    const redo = await ui.call('checkpoints.undo', { id: undo.undoId! });
    expect(redo.conflicts).toEqual([]);
    expect(await read('认知科学/工作记忆.md')).toContain('助手补的。');
    expect(await read('认知科学/注意力瓶颈.md')).toBe('瓶颈理论。\n');
  });

  it('之后又被改过的文件不动、列出来；force 点名的照样恢复', async () => {
    const s = await prepared();
    const agent = connect(s, 'agent');
    const ui = connect(s, 'ui');
    const { id } = await agent.call('checkpoints.begin', { prompt: '改两页' });
    for (const rel of ['认知科学/工作记忆.md', '写作方法/主题.md']) {
      const page = await agent.call('pages.read', { rel });
      await agent.call('pages.write', { rel, content: `${page.content}助手改的。\n`, baseHash: page.hash });
    }
    await agent.call('checkpoints.end', { id });

    const mine = await ui.call('pages.read', { rel: '认知科学/工作记忆.md' });
    await ui.call('pages.write', { rel: '认知科学/工作记忆.md', content: `${mine.content}用户又补了一句。\n`, baseHash: mine.hash });

    const undo = await ui.call('checkpoints.undo', { id });
    expect(undo.conflicts).toEqual([{ rel: '认知科学/工作记忆.md', reason: 'changed' }]);
    expect(undo.restored).toEqual(['写作方法/主题.md']);
    expect(await read('认知科学/工作记忆.md')).toContain('用户又补了一句。');
    expect(await read('写作方法/主题.md')).not.toContain('助手改的');
  });

  it('bash 挪的文件（经对账记进这一轮）撤销时挪回；没改东西的一轮 files 为空', async () => {
    const s = await prepared();
    const agent = connect(s, 'agent');
    const ui = connect(s, 'ui');
    const empty = await agent.call('checkpoints.begin', { prompt: '看看有什么' });
    expect((await agent.call('checkpoints.end', { id: empty.id })).files).toEqual([]);

    const { id } = await agent.call('checkpoints.begin', { prompt: '把工作记忆挪到写作方法' });
    await fs.rename(path.join(wikiRoot, '认知科学/工作记忆.md'), path.join(wikiRoot, '写作方法/工作记忆.md'));
    await agent.call('files.reconcile', { paths: ['认知科学/工作记忆.md', '写作方法/工作记忆.md'] });
    const end = await agent.call('checkpoints.end', { id });
    expect(end.moves).toEqual([{ from: '认知科学/工作记忆.md', to: '写作方法/工作记忆.md' }]);

    const undo = await ui.call('checkpoints.undo', { id });
    expect(undo.conflicts).toEqual([]);
    expect(await exists('认知科学/工作记忆.md')).toBe(true);
    expect(await exists('写作方法/工作记忆.md')).toBe(false);
  });

  it('监听认出的没人认领的改动：没有助手一轮在跑算用户，有就算 AI', async () => {
    const s = await prepared();
    const agent = connect(s, 'agent');
    await write('认知科学/工作记忆.md', '---\ncreated_at: 2026-01-01\n---\n用户在别的编辑器里改的。\n');
    await s.wiki.applyPaths(['认知科学/工作记忆.md']);
    expect(await stateOf(s, '认知科学/工作记忆.md')).toMatchObject({ edited_by_user: 1, edited_by_ai: 0 });

    const { id } = await agent.call('checkpoints.begin', { prompt: '用 bash 改' });
    await write('写作方法/主题.md', '---\nstatus: 未解答\n---\n助手用 bash 改的。\n');
    await s.wiki.applyPaths(['写作方法/主题.md']);
    expect(await stateOf(s, '写作方法/主题.md')).toMatchObject({ edited_by_ai: 1 });
    await agent.call('checkpoints.end', { id });
  });
});
