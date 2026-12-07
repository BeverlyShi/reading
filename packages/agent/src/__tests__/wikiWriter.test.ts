/**
 * 助手写 wiki 经服务（W1）：读过的版本、撞写、未读覆盖、服务重启重试、换根，以及真 Pi 会话里 write / edit 的接法。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hashText } from '@reading/core/wikiWrite';
import type { McpToolDeps } from '@reading/core/tools';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

import { createWenjiAgent } from '../agent.js';
import { createWikiWriter, setWikiWriteClient, textHash, wikiPageRel } from '../tools/wikiWriter.js';

const base = mkdtempSync(join(tmpdir(), 'wenji-writer-'));
const dataDir = join(base, 'data');
const wiki = join(base, 'wiki');
mkdirSync(join(wiki, 'topic'), { recursive: true });
mkdirSync(dataDir, { recursive: true });

afterAll(() => rmSync(base, { recursive: true, force: true }));
afterEach(() => setWikiWriteClient(null));

type Call = { op: string; args: Record<string, unknown> };

/** 假的服务：按 pages.write 的口径比指纹、写盘；calls 记下每次调用 */
function fakeService(opts: { root?: string; fail?: Array<'unavailable' | 'unavailable-after-write'> } = {}) {
  const calls: Call[] = [];
  const fail = [...(opts.fail ?? [])];
  const client = {
    async call(op: string, args: Record<string, unknown>) {
      calls.push({ op, args });
      if (op === 'system.info') return { wikiRoot: opts.root ?? wiki };
      if (op !== 'pages.write') throw new Error(`没想到的调用 ${op}`);
      const mode = fail.shift();
      if (mode === 'unavailable') throw Object.assign(new Error('服务重启'), { code: 'unavailable' });
      const abs = join(wiki, String(args.rel));
      let current: string | null = null;
      try {
        current = readFileSync(abs, 'utf8');
      } catch {
        current = null;
      }
      const currentHash = current === null ? null : textHash(current);
      if (args.baseHash !== null && args.baseHash !== currentHash) throw Object.assign(new Error('conflict'), { code: 'conflict' });
      writeFileSync(abs, String(args.content), 'utf8');
      if (mode === 'unavailable-after-write') throw Object.assign(new Error('断线'), { code: 'unavailable' });
      return { hash: textHash(String(args.content)), version: 1 };
    },
  };
  return { client, calls, writes: () => calls.filter(c => c.op === 'pages.write') };
}

describe('wikiWriter', () => {
  it('指纹与服务的 hashText 同口径；只认页面一类的 .md', async () => {
    expect(textHash('页面 ✓')).toBe(await hashText('页面 ✓'));
    expect(wikiPageRel(join(wiki, 'topic/a.md'), wiki)).toBe('topic/a.md');
    expect(wikiPageRel(join(wiki, 'CLAUDE.md'), wiki)).toBe('CLAUDE.md');
    expect(wikiPageRel(join(wiki, 'topic/a.png'), wiki)).toBeNull();
    expect(wikiPageRel(join(wiki, '.reading/x.md'), wiki)).toBeNull();
    expect(wikiPageRel(join(base, 'outside.md'), wiki)).toBeNull();
  });

  it('没有服务：直写，但读过之后被改了照样不写', async () => {
    const abs = join(wiki, 'topic/direct.md');
    writeFileSync(abs, '旧');
    const writer = createWikiWriter(wiki, 'zh', null);
    expect(writer.viaService).toBe(false);
    await expect(writer.writePage({ absolute: abs, rel: 'topic/direct.md', content: '新', baseHash: textHash('别的') })).rejects.toThrow(/重新 read/);
    await expect(writer.writePage({ absolute: abs, rel: 'topic/direct.md', content: '新', baseHash: null })).rejects.toThrow(/已经有了/);
    expect(await writer.writePage({ absolute: abs, rel: 'topic/direct.md', content: '新', baseHash: textHash('旧') })).toBe(textHash('新'));
    expect(readFileSync(abs, 'utf8')).toBe('新');
  });

  it('有服务：先核对根，再 pages.write（不当场提交 git）；撞写换成给模型的话', async () => {
    const abs = join(wiki, 'topic/svc.md');
    writeFileSync(abs, 'v1');
    const svc = fakeService();
    const writer = createWikiWriter(wiki, 'zh', svc.client as never);
    expect(writer.viaService).toBe(true);
    await writer.writePage({ absolute: abs, rel: 'topic/svc.md', content: 'v2', baseHash: textHash('v1') });
    expect(svc.calls.map(c => c.op)).toEqual(['system.info', 'pages.write']);
    expect(svc.writes()[0].args).toEqual({ rel: 'topic/svc.md', content: 'v2', baseHash: textHash('v1'), commit: false });
    await expect(writer.writePage({ absolute: abs, rel: 'topic/svc.md', content: 'v3', baseHash: textHash('v1') })).rejects.toThrow(/读过之后又被改过/);
    expect(readFileSync(abs, 'utf8')).toBe('v2');
    // 新建但盘上已经有了：不发 pages.write（服务那边 null = 明知覆盖）
    const before = svc.writes().length;
    await expect(writer.writePage({ absolute: abs, rel: 'topic/svc.md', content: 'x', baseHash: null })).rejects.toThrow(/已经有了/);
    expect(svc.writes().length).toBe(before);
  });

  it('服务换了根：不写', async () => {
    const svc = fakeService({ root: join(base, 'other') });
    const writer = createWikiWriter(wiki, 'zh', svc.client as never);
    await expect(writer.writePage({ absolute: join(wiki, 'topic/r.md'), rel: 'topic/r.md', content: 'x', baseHash: null })).rejects.toThrow(/知识库目录.*换过/);
    expect(svc.writes()).toEqual([]);
  });

  it('服务重启：等一下重试一次；断线前其实已经写进去的当写成', async () => {
    const svc = fakeService({ fail: ['unavailable'] });
    const writer = createWikiWriter(wiki, 'zh', svc.client as never);
    await writer.writePage({ absolute: join(wiki, 'topic/retry.md'), rel: 'topic/retry.md', content: 'r', baseHash: null });
    expect(svc.writes().length).toBe(2);
    expect(readFileSync(join(wiki, 'topic/retry.md'), 'utf8')).toBe('r');

    const lost = fakeService({ fail: ['unavailable-after-write'] });
    const w2 = createWikiWriter(wiki, 'zh', lost.client as never);
    expect(await w2.writePage({ absolute: join(wiki, 'topic/retry.md'), rel: 'topic/retry.md', content: 'r2', baseHash: textHash('r') })).toBe(textHash('r2'));
    expect(lost.writes().length).toBe(1);

    const down = fakeService({ fail: ['unavailable', 'unavailable'] });
    const w3 = createWikiWriter(wiki, 'zh', down.client as never);
    await expect(w3.writePage({ absolute: join(wiki, 'topic/down.md'), rel: 'topic/down.md', content: 'd', baseHash: null })).rejects.toThrow(/暂时没响应/);
  });
});

describe('Pi 会话里的 write / edit 经服务', () => {
  const ports = {
    deps: { uiLanguage: async () => 'zh' } as unknown as McpToolDeps,
    isAppRunning: async () => false,
    callApp: async () => {
      throw new Error('app 没开');
    },
  };
  const make = () => createWenjiAgent({ dataDir, wikiRoot: wiki, apiKey: 'test-key', session: 'memory', ports, userContext: false });
  const text = (r: { content: unknown }) => (r.content as Array<{ text?: string }>).map(c => c.text ?? '').join('\n');

  it('新建走服务；覆盖没读过的页面被拒；读过才能写；读过之后用户改了就撞写', async () => {
    const svc = fakeService();
    setWikiWriteClient(svc.client as never);
    writeFileSync(join(wiki, 'topic/user.md'), '用户写的');
    const agent = await make();
    try {
      const tool = (name: string) => agent.session.agent.state.tools.find(t => t.name === name)!;

      // 新建：一次 pages.write，检查结果照样附上（开头一级标题和页面名重复）
      const created = await tool('write').execute('w1', { path: 'topic/new.md', content: '# new\n\n正文' });
      expect(svc.writes().map(c => c.args.rel)).toEqual(['topic/new.md']);
      expect(svc.writes()[0].args.baseHash).toBeNull();
      expect(text(created)).toMatch(/一级标题和页面名/);

      // 自己写过的可以接着整页覆盖（写后记了新指纹）
      await tool('write').execute('w2', { path: 'topic/new.md', content: '正文二' });
      expect(svc.writes()[1].args.baseHash).toBe(textHash('# new\n\n正文'));

      // 没读过的已有页面：拒绝，服务没收到
      await expect(tool('write').execute('w3', { path: 'topic/user.md', content: '覆盖' })).rejects.toThrow(/还没 read 过/);
      expect(svc.writes().length).toBe(2);

      // read 之后可以写
      await tool('read').execute('r1', { path: 'topic/user.md' });
      await tool('write').execute('w4', { path: 'topic/user.md', content: '读过再写' });
      expect(readFileSync(join(wiki, 'topic/user.md'), 'utf8')).toBe('读过再写');

      // 读过之后用户在编辑器里又改了：撞写，盘上保留用户的
      await tool('read').execute('r2', { path: 'topic/user.md' });
      writeFileSync(join(wiki, 'topic/user.md'), '用户又改了');
      await expect(tool('write').execute('w5', { path: 'topic/user.md', content: '助手的' })).rejects.toThrow(/读过之后又被改过/);
      expect(readFileSync(join(wiki, 'topic/user.md'), 'utf8')).toBe('用户又改了');

      // edit 带它自己读到的版本，不要求事先 read
      await tool('edit').execute('e1', { path: 'topic/user.md', edits: [{ oldText: '又改了', newText: '改好了' }] });
      const last = svc.writes().at(-1)!;
      expect(last.args).toMatchObject({ rel: 'topic/user.md', content: '用户改好了', baseHash: textHash('用户又改了'), commit: false });

      // 工作区、wiki 里的非页面文件照旧直写
      const before = svc.writes().length;
      await tool('write').execute('w6', { path: 'topic/data.json', content: '{}' });
      expect(readFileSync(join(wiki, 'topic/data.json'), 'utf8')).toBe('{}');
      expect(svc.writes().length).toBe(before);
    } finally {
      agent.dispose();
    }
  });
});
