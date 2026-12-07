/**
 * 工具在服务里执行（任务 14b 起主题四件，架构 v2 任务 B5 起全部，tools.call）：写入走服务的写入命令、按发起方记 AI 改动并发批次；
 * 撞写防护（模型读过之后用户改了，整页重写被拒、定点替换照常）；工具层面的失败还原成 McpToolError；
 * 导入经反向调用交给界面。用真的临时目录（监听关掉：写入命令自己把改动推进索引）。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ApiError } from '../../api/protocol.js';
import { validateArgs, type ChangeMessage } from '../../api/index.js';
import { callServiceTool, McpToolError, runsInService } from '../../tools/index.js';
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

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-tools-'));
  wikiRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'svc-tools-root-')));
  await seedWiki();
});

afterEach(async () => {
  svc?.close();
  svc = null;
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.rm(wikiRoot, { recursive: true, force: true });
});


const tool = (client: ReturnType<typeof connect>, name: string, args: Record<string, unknown>) =>
  callServiceTool(client, name, args) as Promise<Record<string, unknown>>;

describe('选路', () => {
  it('对外的工具全部在服务执行，不认识的工具名不在', () => {
    expect(runsInService('browse_topics', { action: 'read' })).toBe(true);
    expect(runsInService('manage_files', { action: 'import' })).toBe(true);
    expect(runsInService('edit_page', { action: 'edit', title: 'x' })).toBe(true);
    expect(runsInService('edit_page', { action: 'create', kind: '速递' })).toBe(true);
    expect(runsInService('check_feeds', {})).toBe(true);
    expect(runsInService('manage_feeds', {})).toBe(true);
    expect(runsInService('transcribe_media', {})).toBe(true);
    expect(runsInService('get_app_context', {})).toBe(true);
    expect(runsInService('no_such_tool', {})).toBe(false);
  });
});

describe('tools.call', () => {
  it('助手建主题、建页、改页：落盘，记成 AI 改的，批次标着 agent', async () => {
    const s = await prepared();
    const agent = connect(s, 'agent');
    const batches: ChangeMessage[] = [];
    agent.onChange(m => batches.push(m));

    const made = await tool(agent, 'manage_topics', { action: 'create', name: '睡眠研究', intro: '睡眠与记忆' });
    expect(made.path).toBe('睡眠研究/主题.md');
    // 新建的主题首页是原生文档（主题.tiptap.json），索引里的 rel 仍是 主题.md
    expect(await exists('睡眠研究/主题.tiptap.json')).toBe(true);
    expect(await read('主题介绍.md')).toContain('睡眠研究');

    const created = await tool(agent, 'edit_page', { action: 'create', kind: '页面', title: '睡眠周期', topic: '睡眠研究', body: '一夜四到五个周期。' });
    expect(JSON.stringify(created)).toContain('睡眠周期');
    const rel = '睡眠研究/睡眠周期.md';
    expect(await read(rel)).toContain('一夜四到五个周期。');

    await tool(agent, 'edit_page', { action: 'edit', title: '睡眠周期', old_text: '四到五个', new_text: '四到六个' });
    expect(await read(rel)).toContain('一夜四到六个周期。');
    const [row] = await s.repo.db.select<Array<{ edited_by_user: number; edited_by_ai: number }>>(
      'SELECT edited_by_user, edited_by_ai FROM wiki_page_state WHERE root = ? AND rel = ?', [wikiRoot, rel],
    );
    expect(row).toMatchObject({ edited_by_user: 0, edited_by_ai: 1 });

    await new Promise(r => setTimeout(r, 20));
    const changes = batches.filter((m): m is Extract<ChangeMessage, { type: 'changes' }> => m.type === 'changes');
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.every(m => m.origin === 'agent')).toBe(true);
    expect(changes.some(m => m.changes.some(c => c.entity === 'page' && c.key === rel))).toBe(true);

    // 读：服务里的索引立刻看得到刚写的
    const read1 = await tool(agent, 'browse_topics', { action: 'read', title: '睡眠周期' });
    expect(JSON.stringify(read1)).toContain('四到六个');
  });

  it('撞写：助手读过之后用户改了，整页重写被拒、盘上留用户的；定点替换照常；重读之后再重写成功', async () => {
    const s = await prepared();
    const ui = connect(s, 'ui');
    const agent = connect(s, 'agent');
    const rel = '认知科学/工作记忆.md';

    await tool(agent, 'browse_topics', { action: 'read', title: '工作记忆' });
    const mine = await ui.call('pages.read', { rel });
    const userText = `${mine.content}用户补了一句。\n`;
    await ui.call('pages.write', { rel, content: userText, baseHash: mine.hash });

    const err = await tool(agent, 'edit_page', { action: 'edit', title: '工作记忆', rewrite: true, new_text: '助手整页重写。' })
      .catch(e => e as Error);
    expect(err).toBeInstanceOf(McpToolError);
    expect((err as Error).message).toContain('重新读取');
    expect(await read(rel)).toBe(userText);

    // 定点替换落在当前内容上：不拦
    await tool(agent, 'edit_page', { action: 'edit', title: '工作记忆', old_text: '用户补了一句。', new_text: '用户补了一句，助手润色。' });
    expect(await read(rel)).toContain('用户补了一句，助手润色。');

    // 重读之后再整页重写：成功
    await tool(agent, 'browse_topics', { action: 'read', title: '工作记忆' });
    await tool(agent, 'edit_page', { action: 'edit', title: '工作记忆', rewrite: true, new_text: '助手整页重写。' });
    expect(await read(rel)).toContain('助手整页重写。');
    expect(await read(rel)).not.toContain('用户补了一句');
  });

  it('工具层面的失败还原成 McpToolError；不认识的工具回 unknown_op', async () => {
    const s = await prepared();
    const mcp = connect(s, 'mcp');
    await expect(tool(mcp, 'edit_page', { action: 'edit', title: '没有这一页', old_text: 'a', new_text: 'b' }))
      .rejects.toBeInstanceOf(McpToolError);
    await expect(tool(mcp, 'manage_topics', { action: 'create', name: '认知科学' })).rejects.toBeInstanceOf(McpToolError);
    const err = await mcp.call('tools.call', { name: 'no_such_tool', args: {} }).catch(e => e as ApiError);
    expect((err as ApiError).code).toBe('unknown_op');
  });

  it('导入经反向调用交给界面；界面没开如实报错', async () => {
    const s = await prepared();
    const agent = connect(s, 'agent');
    const off = await tool(agent, 'manage_files', { action: 'import', items: ['https://example.com/a'], to: '认知科学' });
    expect(JSON.stringify(off)).toContain('窗口开着');

    const ui = connect(s, 'ui');
    const asked: unknown[] = [];
    ui.serveUi({
      'ui.importInto': async args => {
        asked.push(args);
        return [{ source: 'https://example.com/a', status: 'imported', title: '文章 A', bookId: 'b9', rel: '认知科学/文章 A.md' }];
      },
    });
    await ui.ready();
    const result = await tool(agent, 'manage_files', { action: 'import', items: ['https://example.com/a'], to: '认知科学' });
    expect(asked).toEqual([{ sources: [{ kind: 'url', value: 'https://example.com/a' }], destDir: '认知科学' }]);
    expect(JSON.stringify(result)).toContain('文章 A');
  });

  it('订阅：manage_feeds / check_feeds 在服务里读库，不再回界面', async () => {
    const s = await prepared();
    const mcp = connect(s, 'mcp');
    await s.repo.db.execute(
      "INSERT INTO feeds (id, title, url, interval_min, enabled, created_at) VALUES ('f1', '某博客', 'https://example.com/feed', 60, 1, 0)",
    );
    expect(JSON.stringify(await tool(mcp, 'manage_feeds', { action: 'list' }))).toContain('某博客');
    expect(await tool(mcp, 'check_feeds', { action: 'list' })).toBeTruthy();
  });

  it('现场：界面没开回「app 没开」；界面开着反问界面（带 full）', async () => {
    const s = await prepared();
    const mcp = connect(s, 'mcp');
    expect(await tool(mcp, 'get_app_context', {})).toBeTruthy();

    const ui = connect(s, 'ui');
    const asked: unknown[] = [];
    ui.serveUi({
      'ui.appContext': async args => {
        asked.push(args);
        return { page: '认知科学/主题.md' };
      },
    });
    await ui.ready();
    expect(await tool(mcp, 'get_app_context', { full: true })).toEqual({ page: '认知科学/主题.md' });
    expect(asked).toEqual([{ full: true }]);
  });

  it('开转写：界面没开如实报错；开着交给界面', async () => {
    const s = await prepared();
    await s.repo.db.execute(
      "INSERT INTO books (id, file_path, title, created_at, format, rel_path) VALUES ('b2', '/x/播客.m4a', '播客', 0, 'transcript', '认知科学/播客.md')",
    );
    const agent = connect(s, 'agent');
    await expect(tool(agent, 'transcribe_media', { book_id: 'b2' })).rejects.toThrow(/窗口开着/);

    const ui = connect(s, 'ui');
    const asked: unknown[] = [];
    ui.serveUi({
      'ui.startTranscription': async args => {
        asked.push(args);
        return { started: true };
      },
      'ui.transcribeState': async () => ({ state: 'idle', label: null }),
    });
    await ui.ready();
    await tool(agent, 'transcribe_media', { book_id: 'b2' });
    expect(asked).toEqual([{ bookId: 'b2', force: false }]);
  });
});
