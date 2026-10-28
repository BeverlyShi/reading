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

describe('checkToolCall：Pi 自带的写入与命令永远拦', () => {
  it.each(['bash', 'powershell', 'write', 'edit'])('%s', tool => {
    expect(checkToolCall(tool, { command: 'ls', path: 'topics/a.md' }, chat)).toMatch(/不可用/);
  });
});

describe('checkToolCall：后台会话只能新建', () => {
  it('对话里写工具照常放行', () => {
    expect(checkToolCall('edit_page', { action: 'edit', title: 'x' }, chat)).toBeNull();
    expect(checkToolCall('manage_topics', { action: 'delete' }, chat)).toBeNull();
    expect(checkToolCall('manage_feeds', { action: 'unfollow' }, chat)).toBeNull();
  });

  it('后台只放行新建类动作', () => {
    expect(checkToolCall('edit_page', { action: 'create', kind: '速递' }, background)).toBeNull();
    expect(checkToolCall('manage_topics', { action: 'create' }, background)).toBeNull();
    expect(checkToolCall('manage_feeds', { action: 'list' }, background)).toBeNull();
    expect(checkToolCall('edit_page', { action: 'edit', title: 'x' }, background)).toMatch(/后台任务只能新建/);
    expect(checkToolCall('edit_page', { action: 'delete', title: 'x' }, background)).toMatch(/后台任务只能新建/);
    expect(checkToolCall('manage_topics', { action: 'move' }, background)).toMatch(/后台任务只能新建/);
    expect(checkToolCall('manage_feeds', { action: 'unfollow' }, background)).toMatch(/后台任务只能新建/);
    expect(checkToolCall('manage_feeds', {}, background)).toMatch(/后台任务只能新建/);
  });

  it('花钱的 transcribe_media：对话里放行，后台整件拦下', () => {
    expect(checkToolCall('transcribe_media', { book_id: 'b_pod001' }, chat)).toBeNull();
    expect(checkToolCall('transcribe_media', { book_id: 'b_pod001' }, background)).toMatch(/要花用户的钱，后台任务不能调/);
  });

  it('读工具在后台也照常', () => {
    expect(checkToolCall('check_feeds', { action: 'list' }, background)).toBeNull();
    expect(checkToolCall('browse_topics', {}, background)).toBeNull();
  });
});

describe('执行命令：设置打开后只在对话里放行，每条都问用户', () => {
  it('打开开关后对话里放行，后台照拦', () => {
    expect(checkToolCall('bash', { command: 'ls' }, { ...chat, bashAllowed: true })).toBeNull();
    expect(checkToolCall('bash', { command: 'ls' }, { ...background, bashAllowed: true })).toMatch(/不可用/);
    expect(checkToolCall('write', { path: 'a.md' }, { ...chat, bashAllowed: true })).toMatch(/不可用/);
  });

  it('write / edit 只能写工作区：相对路径按工作区解析，wiki 和外面都拦，后台照拦', () => {
    const code: GuardOptions = { ...chat, bashAllowed: true, workspace: outside };
    expect(checkToolCall('write', { path: 'job/a.py' }, code)).toBeNull();
    expect(checkToolCall('edit', { path: join(outside, 'secret.txt') }, code)).toBeNull();
    expect(checkToolCall('write', { path: join(wiki, 'topics/a.md') }, code)).toMatch(/只能在工作区里写文件/);
    expect(checkToolCall('write', { path: '../wiki/topics/a.md' }, code)).toMatch(/只能在工作区里写文件/);
    expect(checkToolCall('edit', { path: '~/.zshrc' }, code)).toMatch(/只能在工作区里写文件/);
    expect(checkToolCall('write', {}, code)).toMatch(/只能在工作区里写文件/);
    expect(checkToolCall('write', { path: 'a.py' }, { ...code, mode: 'background' })).toMatch(/不可用/);
    expect(checkToolCall('powershell', { command: 'ls' }, code)).toMatch(/不可用/);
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
