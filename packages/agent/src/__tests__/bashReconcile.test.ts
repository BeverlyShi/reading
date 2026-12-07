/**
 * bash 之后的对账（W2）：列目录比出动过的路径、交服务 files.reconcile、把做了什么说给模型；没有服务退回只说主题文件夹。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as pi from '@earendil-works/pi-coding-agent';
import { afterAll, describe, expect, it } from 'vitest';

import { changedPaths, reconcileNote, snapshotTree, type ReconcileResult } from '../tools/bashReconcile.js';
import { createCodeTools } from '../tools/codeTools.js';

const base = mkdtempSync(join(tmpdir(), 'wenji-bash-reconcile-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const empty: ReconcileResult = {
  moves: [], renames: [], imports: [], missingBooks: [], removed: [], modifiedPages: [], addedPages: [],
  newTopics: [], removedTopics: [], rewritten: [], structural: false,
};

function wikiWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(base, 'wiki-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

describe('snapshotTree / changedPaths', () => {
  it('新增、删掉、内容变了的都报；隐藏目录不看；超过上限不列', () => {
    const root = wikiWith({ 'AI/主题.md': '# AI', 'AI/a.md': 'a', '.git/HEAD': 'x', '写作/b.md': 'b' });
    const before = snapshotTree(root)!;
    expect([...before.keys()].sort()).toEqual(['AI', 'AI/a.md', 'AI/主题.md', '写作', '写作/b.md']);
    rmSync(join(root, '写作'), { recursive: true });
    writeFileSync(join(root, 'AI/a.md'), 'a longer');
    writeFileSync(join(root, 'AI/c.md'), 'c');
    writeFileSync(join(root, '.git/HEAD'), 'changed');
    expect(changedPaths(before, snapshotTree(root)!).sort()).toEqual(['AI/a.md', 'AI/c.md', '写作', '写作/b.md']);
    expect(snapshotTree(root, 2)).toBeNull();
  });
});

describe('reconcileNote', () => {
  it('主题改名、挪动、改写别的页、新主题（带近名提醒）、原文不见了都说到；什么都没做是空串', () => {
    const note = reconcileNote({
      ...empty,
      moves: [{ from: 'AI', to: '人工智能' }, { from: '写作/旧.md', to: '写作/新.md' }],
      renames: [{ from: 'AI/主题.md', to: '人工智能/主题.md' }, { from: '写作/旧.md', to: '写作/新.md' }],
      rewritten: ['读书/引用方.md'],
      newTopics: ['机器学习'],
      missingBooks: [{ id: 'b1', title: 'MemGPT', rel: 'AI/x.pdf' }],
      structural: true,
    }, ['AI', '机器学习笔记'], 'zh');
    expect(note).toContain('「AI」 → 「人工智能」');
    expect(note).toContain('写作/旧.md → 写作/新.md');
    expect(note).toContain('读书/引用方.md');
    expect(note).toContain('新建了主题「机器学习」');
    expect(note).toContain('「机器学习笔记」');
    expect(note).toContain('《MemGPT》');
    expect(note).not.toContain('AI → 人工智能');
    expect(reconcileNote(empty, [], 'zh')).toBe('');
  });
});

describe('bash 包一层对账', () => {
  function bashTool(wiki: string, client: { call: (op: string, args: unknown) => Promise<unknown> } | null) {
    const workspace = mkdtempSync(join(base, 'ws-'));
    const tools = createCodeTools(pi, {
      wikiRoot: wiki,
      workspace,
      sandboxProfile: null,
      reconcileClient: client as never,
      lang: 'zh',
    });
    const bash = tools.find(tool => tool.name === 'bash')!;
    return (command: string) => bash.execute('t1', { command } as never, undefined, undefined, undefined as never) as Promise<{ content: Array<{ type: string; text?: string }> }>;
  }
  const textOf = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map(c => c.text ?? '').join('\n');

  it('盘上动了：带着改动之前的文件与文件夹调 files.reconcile，摘要附在结果后面', async () => {
    const wiki = wikiWith({ '写作/旧.md': '# 旧', '写作/主题.md': '# 写作' });
    const calls: Array<{ op: string; args: { paths: string[]; known: { files: string[]; dirs: string[] } } }> = [];
    const run = bashTool(wiki, {
      async call(op, args) {
        calls.push({ op, args: args as never });
        return { ...empty, moves: [{ from: '写作/旧.md', to: '写作/新.md' }], renames: [{ from: '写作/旧.md', to: '写作/新.md' }], structural: true };
      },
    });
    const out = await run('mv 写作/旧.md 写作/新.md');
    expect(calls).toHaveLength(1);
    expect(calls[0].op).toBe('files.reconcile');
    expect(calls[0].args.paths.sort()).toEqual(['写作/新.md', '写作/旧.md']);
    expect(calls[0].args.known.files.sort()).toEqual(['写作/主题.md', '写作/旧.md']);
    expect(calls[0].args.known.dirs).toEqual(['写作']);
    expect(textOf(out)).toContain('app 认出了挪动 写作/旧.md → 写作/新.md');
  });

  it('盘上没动：不调服务', async () => {
    const wiki = wikiWith({ 'AI/主题.md': '# AI' });
    const calls: string[] = [];
    const run = bashTool(wiki, { async call(op) { calls.push(op); return empty; } });
    await run('ls');
    expect(calls).toEqual([]);
  });

  it('服务报错或没有服务：退回只说主题文件夹的变化', async () => {
    const wiki = wikiWith({ 'AI/主题.md': '# AI' });
    const failing = bashTool(wiki, { async call() { throw Object.assign(new Error('down'), { code: 'unavailable' }); } });
    expect(textOf(await failing('mv AI 人工智能'))).toContain('主题「AI」改名成了「人工智能」');
    const none = bashTool(wiki, null);
    expect(textOf(await none('mkdir 新主题'))).toContain('新建了主题「新主题」');
  });
});
