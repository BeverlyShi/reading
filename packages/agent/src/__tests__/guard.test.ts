import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { BASH_DENIED, checkToolCall, expandToAbsolute, guardExtension, type GuardOptions } from '../extensions/guard.js';

const base = mkdtempSync(join(tmpdir(), 'wenji-guard-'));
const wiki = join(base, 'wiki');
const skills = join(base, 'skills');
const outside = join(base, 'outside');
mkdirSync(join(wiki, 'topics'), { recursive: true });
mkdirSync(skills, { recursive: true });
mkdirSync(outside, { recursive: true });
writeFileSync(join(wiki, 'topics', 'a.md'), '# a');
writeFileSync(join(outside, 'secret.txt'), 'secret');
// wiki 里一条指向外面的软链：解析成真实路径后必须被拦
symlinkSync(outside, join(wiki, 'escape'));

afterAll(() => rmSync(base, { recursive: true, force: true }));

const chat: GuardOptions = { cwd: wiki, readRoots: [wiki, skills], mode: 'chat' };
const background: GuardOptions = { ...chat, mode: 'background' };

describe('checkToolCall：读文件只限 wiki 和 skill 目录', () => {
  it('wiki 里的相对、绝对路径放行，不传 path 当作 wiki 根', () => {
    expect(checkToolCall('read', { path: 'topics/a.md' }, chat)).toBeNull();
    expect(checkToolCall('read', { path: join(wiki, 'topics/a.md') }, chat)).toBeNull();
    expect(checkToolCall('ls', {}, chat)).toBeNull();
    expect(checkToolCall('find', { pattern: '**/*.md' }, chat)).toBeNull();
    expect(checkToolCall('grep', { pattern: 'x', path: 'topics' }, chat)).toBeNull();
  });

  it('skill 目录放行（不然模型读不到 skill）', () => {
    expect(checkToolCall('read', { path: join(skills, 'daily-briefing/SKILL.md') }, chat)).toBeNull();
  });

  it('wiki 外面的路径一律拦：绝对路径、../、~、软链', () => {
    expect(checkToolCall('read', { path: '/etc/hosts' }, chat)).toMatch(/只能读 wiki 目录/);
    expect(checkToolCall('read', { path: '../outside/secret.txt' }, chat)).toMatch(/只能读 wiki 目录/);
    expect(checkToolCall('read', { path: '~/.ssh/config' }, chat)).toMatch(/只能读 wiki 目录/);
    expect(checkToolCall('read', { path: 'escape/secret.txt' }, chat)).toMatch(/只能读 wiki 目录/);
    expect(checkToolCall('ls', { path: '/' }, chat)).toMatch(/只能读 wiki 目录/);
    expect(checkToolCall('grep', { pattern: 'x', path: '..' }, chat)).toMatch(/只能读 wiki 目录/);
  });

  it('@ 前缀与 ~ 照 Pi 的口径展开', () => {
    expect(expandToAbsolute('@topics/a.md', wiki)).toBe(join(wiki, 'topics/a.md'));
    expect(expandToAbsolute('~/x', wiki)).toBe(join(homedir(), 'x'));
  });
});

describe('checkToolCall：powershell 永远拦，bash 只在打开开关的对话里放行', () => {
  it('powershell / 没打开的 bash 拦', () => {
    expect(checkToolCall('powershell', { command: 'ls' }, chat)).toMatch(/不可用/);
    expect(checkToolCall('bash', { command: 'ls' }, chat)).toMatch(/不可用/);
  });
});

describe('checkToolCall：write / edit 能写 wiki（.git 除外）和工作区，相对路径按 wiki 根目录解析', () => {
  const code: GuardOptions = { ...chat, bashAllowed: true, workspace: outside };

  it('wiki 里的相对、绝对路径放行，不开 bash 也放行', () => {
    expect(checkToolCall('write', { path: 'topics/new.md' }, chat)).toBeNull();
    expect(checkToolCall('edit', { path: join(wiki, 'topics/a.md') }, chat)).toBeNull();
    expect(checkToolCall('write', { path: '.reading/components/timeline.md' }, chat)).toBeNull();
  });

  it('工作区放行；.git、wiki 外面、软链出去的都拦；没传 path 拦', () => {
    expect(checkToolCall('write', { path: join(outside, 'job/a.py') }, code)).toBeNull();
    expect(checkToolCall('write', { path: '.git/config' }, code)).toMatch(/\.git/);
    expect(checkToolCall('write', { path: join(outside, 'x.md') }, chat)).toMatch(/只能写 wiki 目录/);
    expect(checkToolCall('write', { path: '../outside/x.md' }, chat)).toMatch(/只能写 wiki 目录/);
    expect(checkToolCall('edit', { path: '~/.zshrc' }, code)).toMatch(/只能写 wiki 目录/);
    expect(checkToolCall('write', { path: 'escape/secret.txt' }, chat)).toMatch(/只能写 wiki 目录/);
    expect(checkToolCall('write', {}, chat)).toMatch(/要传 path/);
  });
});

describe('checkToolCall：后台会话只能新建', () => {
  it('对话里订阅与转写照常放行', () => {
    expect(checkToolCall('check_feeds', { action: 'mark', status: 'seen', all: true }, chat)).toBeNull();
    expect(checkToolCall('manage_feeds', { action: 'unfollow' }, chat)).toBeNull();
  });

  it('后台：没有 bash / edit，write 只能新建（已存在就拦）', () => {
    expect(checkToolCall('bash', { command: 'ls' }, { ...background, bashAllowed: true })).toMatch(/不可用/);
    expect(checkToolCall('edit', { path: 'topics/a.md' }, background)).toMatch(/后台任务只能新建文件/);
    expect(checkToolCall('write', { path: 'topics/new.md' }, background)).toBeNull();
    expect(checkToolCall('write', { path: 'topics/a.md' }, background)).toMatch(/已经存在/);
  });

  it('后台按动作放行：订阅只能看，import_file / check_maps 照常', () => {
    expect(checkToolCall('check_feeds', { action: 'list' }, background)).toBeNull();
    expect(checkToolCall('check_feeds', { action: 'read', item: 'x' }, background)).toBeNull();
    expect(checkToolCall('check_feeds', { action: 'mark', status: 'seen' }, background)).toMatch(/后台任务只能新建/);
    expect(checkToolCall('manage_feeds', { action: 'list' }, background)).toBeNull();
    expect(checkToolCall('manage_feeds', { action: 'unfollow' }, background)).toMatch(/后台任务只能新建/);
    expect(checkToolCall('manage_feeds', {}, background)).toMatch(/后台任务只能新建/);
    expect(checkToolCall('import_file', { items: ['https://a'], to: 'X' }, background)).toBeNull();
    expect(checkToolCall('check_maps', { title: 'A' }, background)).toBeNull();
  });

  it('花钱的 transcribe_media：对话里放行，后台整件拦下', () => {
    expect(checkToolCall('transcribe_media', { path: 'p/a.mp3' }, chat)).toBeNull();
    expect(checkToolCall('transcribe_media', { path: 'p/a.mp3' }, background)).toMatch(/要花用户的钱，后台任务不能调/);
  });
});

describe('checkToolCall：只读任务什么都不能写', () => {
  const readOnly: GuardOptions = { ...background, readOnly: true };

  it('write / edit / bash 一律拦，新文件也不行', () => {
    expect(checkToolCall('write', { path: 'topics/new.md', content: 'x' }, readOnly)).toMatch(/只读任务/);
    expect(checkToolCall('edit', { path: 'topics/a.md' }, readOnly)).toMatch(/只读任务/);
    expect(checkToolCall('bash', { command: 'ls' }, { ...readOnly, mode: 'chat', bashAllowed: true })).toMatch(/只读任务/);
  });

  it('写库的工具与动作一律拦', () => {
    expect(checkToolCall('import_file', { items: ['https://a'], to: 'X' }, readOnly)).toMatch(/只读任务/);
    expect(checkToolCall('transcribe_media', { path: 'p/a.mp3' }, readOnly)).toMatch(/只读任务/);
    expect(checkToolCall('check_feeds', { action: 'mark', status: 'seen' }, readOnly)).toMatch(/只读任务/);
    expect(checkToolCall('manage_feeds', { action: 'follow' }, readOnly)).toMatch(/只读任务/);
    expect(checkToolCall('manage_feeds', {}, readOnly)).toMatch(/只读任务/);
    expect(checkToolCall('ask_user', { questions: [] }, readOnly)).toMatch(/只读任务/);
    expect(checkToolCall('some_app_tool', {}, readOnly)).toMatch(/只读任务/);
  });

  it('读文件、读订阅、看地图、读网页、搜索放行；读文件照旧只限能读的目录', () => {
    expect(checkToolCall('read', { path: 'topics/a.md' }, readOnly)).toBeNull();
    expect(checkToolCall('grep', { pattern: 'x' }, readOnly)).toBeNull();
    expect(checkToolCall('read', { path: '/etc/hosts' }, readOnly)).toMatch(/只能读 wiki 目录/);
    expect(checkToolCall('check_feeds', { action: 'read', item: 'x' }, readOnly)).toBeNull();
    expect(checkToolCall('manage_feeds', { action: 'list' }, readOnly)).toBeNull();
    expect(checkToolCall('check_maps', { title: 'A' }, readOnly)).toBeNull();
    expect(checkToolCall('fetch_url', { url: 'https://a' }, readOnly)).toBeNull();
    expect(checkToolCall('web_search', { query: 'x' }, readOnly)).toBeNull();
  });
});

describe('执行命令：设置打开后只在对话里放行，每条都问用户', () => {
  it('打开开关后对话里放行，后台照拦', () => {
    expect(checkToolCall('bash', { command: 'ls' }, { ...chat, bashAllowed: true })).toBeNull();
    expect(checkToolCall('bash', { command: 'ls' }, { ...background, bashAllowed: true })).toMatch(/不可用/);
  });

  type Handler = (event: { toolName: string; input: Record<string, unknown> }) => Promise<unknown>;
  function handlerOf(opts: GuardOptions): Handler {
    let handler: Handler | undefined;
    const pi = { on: (_name: string, h: Handler) => { handler = h; } };
    (guardExtension(opts) as unknown as (p: typeof pi) => void)(pi);
    return handler!;
  }

  it('用户点允许才跑，拒绝或没人能答都拦', async () => {
    const asked: string[] = [];
    const allow = handlerOf({ ...chat, bashAllowed: true, confirmBash: async c => { asked.push(c); return true; } });
    expect(await allow({ toolName: 'bash', input: { command: 'git log -1' } })).toBeUndefined();
    expect(asked).toEqual(['git log -1']);

    const deny = handlerOf({ ...chat, bashAllowed: true, confirmBash: async () => false });
    expect(await deny({ toolName: 'bash', input: { command: 'rm -rf x' } })).toEqual({ block: true, reason: BASH_DENIED });

    const nobody = handlerOf({ ...chat, bashAllowed: true });
    expect(await nobody({ toolName: 'bash', input: { command: 'ls' } })).toEqual({ block: true, reason: BASH_DENIED });
  });
});
