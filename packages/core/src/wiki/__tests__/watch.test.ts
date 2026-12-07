/**
 * 文件监听：自写登记（2 秒内丢掉 app 自己的事件，文件夹按前缀）、忽略项、300ms 防抖攒批、平台不支持递归时降级。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetSelfWrites,
  isIgnoredWikiRel,
  isSelfWrite,
  noteSelfWrite,
  SELF_WRITE_TTL_MS,
  serviceWriteRels,
  startWikiWatch,
  type WatchFn,
} from '../watch.js';
import { wikiCanonicalRoot, wikiCreateFile, wikiListFiles, wikiMove, wikiRemoveDir, wikiStatPaths, wikiWriteFile } from '../index.js';

const roots: string[] = [];

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-watch-test-'));
  roots.push(root);
  return root;
}

beforeEach(() => __resetSelfWrites());

afterEach(() => {
  vi.useRealTimers();
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

/** 假的 fs.watch：测试手动发事件 */
function fakeWatch() {
  let listener: ((event: string, filename: string | null) => void) | null = null;
  let errorCb: ((err: Error) => void) | null = null;
  const closed = { value: false };
  const watch: WatchFn = (_root, _opts, cb) => {
    listener = cb;
    return {
      close: () => { closed.value = true; },
      on: (_event, cb2) => { errorCb = cb2; },
    };
  };
  return {
    watch,
    closed,
    emit: (filename: string) => listener?.('rename', filename),
    fail: (message: string) => errorCb?.(new Error(message)),
  };
}

describe('自写登记', () => {
  it('登记过的路径 2 秒内算自写，过期就不算', () => {
    noteSelfWrite('/w/a.md', { now: 1000 });
    expect(isSelfWrite('/w/a.md', 1000 + SELF_WRITE_TTL_MS - 1)).toBe(true);
    expect(isSelfWrite('/w/a.md', 1000 + SELF_WRITE_TTL_MS)).toBe(false);
    expect(isSelfWrite('/w/b.md', 1000)).toBe(false);
  });

  it('前缀登记连同底下一切；普通登记只认自己', () => {
    noteSelfWrite('/w/主题A', { prefix: true, now: 0 });
    noteSelfWrite('/w/待整理', { now: 0 });
    expect(isSelfWrite('/w/主题A/论文/x.pdf', 10)).toBe(true);
    expect(isSelfWrite('/w/主题AB/x.pdf', 10)).toBe(false);
    expect(isSelfWrite('/w/待整理', 10)).toBe(true);
    expect(isSelfWrite('/w/待整理/新放进来.pdf', 10)).toBe(false);
  });

  it('分解形式的名字（访达报上来的）与登记时的组合形式视为同一个', () => {
    noteSelfWrite('/w/café.md'.normalize('NFC'), { now: 0 });
    expect(isSelfWrite('/w/café.md'.normalize('NFD'), 10)).toBe(true);
  });

  it('core 的写盘 / 新建 / 挪动 / 删文件夹都会登记', async () => {
    const root = tempRoot();
    const rootC = await wikiCanonicalRoot(root);
    fs.mkdirSync(path.join(rootC, '主题A'));
    await wikiWriteFile(root, '主题A/笔记.md', '# x', false);
    expect(isSelfWrite(path.join(rootC, '主题A/笔记.md'))).toBe(true);
    await wikiCreateFile(root, '主题A/新页.md', 'y');
    expect(isSelfWrite(path.join(rootC, '主题A/新页.md'))).toBe(true);
    await wikiMove(root, '主题A', '主题B');
    expect(isSelfWrite(path.join(rootC, '主题B/笔记.md'))).toBe(true);
    expect(isSelfWrite(path.join(rootC, '主题A/新页.md'))).toBe(true);
    __resetSelfWrites();
    await wikiRemoveDir(root, '主题B', true);
    expect(isSelfWrite(path.join(rootC, '主题B/新页.md'))).toBe(true);
  });
});

describe('忽略项', () => {
  it('隐藏项、编辑器临时文件不报', () => {
    for (const rel of ['.git/index', '.reading/components/x.json', '主题A/.DS_Store', '主题A/~$稿.docx', '主题A/.笔记.md.swp', '笔记.md~', '主题A/.~lock.x#']) {
      expect(isIgnoredWikiRel(rel)).toBe(true);
    }
    for (const rel of ['主题A/论文/x.pdf', '待整理/a.epub', '主题A/主题.tiptap.json']) {
      expect(isIgnoredWikiRel(rel)).toBe(false);
    }
  });

  it('主题共享数据 <主题>/.data/<名>.json 照报，别的点开头路径照旧忽略', () => {
    for (const rel of ['主题A/.data/plan.json', '主题A/.data/route-1.json']) expect(isIgnoredWikiRel(rel)).toBe(false);
    for (const rel of ['主题A/.data', '主题A/.data/Plan.json', '主题A/.data/.plan.json.tmp', '主题A/.data/x/y.json',
      '.data/plan.json', '.reading/.data/plan.json', '主题A/子/.data/plan.json', '主题A/.data/plan.md']) {
      expect(isIgnoredWikiRel(rel)).toBe(true);
    }
  });
});

describe('startWikiWatch', () => {
  it('300ms 防抖攒成一批、去重、去掉忽略项与自写，路径统一成正斜杠', () => {
    vi.useFakeTimers();
    const fake = fakeWatch();
    const batches: string[][] = [];
    const handle = startWikiWatch('/w', { onChange: rels => batches.push(rels), watch: fake.watch, log: () => {} });
    expect(handle).not.toBeNull();
    noteSelfWrite('/w/主题A/自己写的.md');
    fake.emit('主题A/论文/x.pdf');
    fake.emit('.git/index');
    fake.emit('主题A/自己写的.md');
    vi.advanceTimersByTime(200);
    fake.emit('主题A\\论文\\x.pdf');
    fake.emit('待整理/y.epub');
    vi.advanceTimersByTime(299);
    expect(batches).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(batches).toEqual([['主题A/论文/x.pdf', '待整理/y.epub']]);
    handle!.close();
    expect(fake.closed.value).toBe(true);
  });

  it('别的进程（知识库服务）写的盘：登记晚于事件到达，防抖结束时再比一次照样丢掉', () => {
    vi.useFakeTimers();
    const fake = fakeWatch();
    const batches: string[][] = [];
    const handle = startWikiWatch('/w', { onChange: rels => batches.push(rels), watch: fake.watch, log: () => {} });
    fake.emit('主题A/页.md');
    fake.emit('主题B/挪走的/x.md');
    fake.emit('主题A/别人改的.md');
    vi.advanceTimersByTime(50);
    // 服务的变更批次到了：页面改写 + 文件夹挪动
    for (const { rel, prefix } of serviceWriteRels({
      origin: 'ui',
      changes: [
        { entity: 'page', op: 'upsert', key: '主题A/页.md' },
        { entity: 'entry', op: 'move', from: '主题B/挪走的', key: '主题B/新名' },
      ],
    })) noteSelfWrite(`/w/${rel}`, { prefix });
    vi.advanceTimersByTime(300);
    expect(batches).toEqual([['主题A/别人改的.md']]);
    handle!.close();
  });

  it('文件监听自己报的、服务自己做的批次不登记', () => {
    expect(serviceWriteRels({ origin: 'watcher', changes: [{ entity: 'page', op: 'upsert', key: 'a.md' }] })).toEqual([]);
    expect(serviceWriteRels({ origin: 'service', changes: [{ entity: 'page', op: 'upsert', key: 'a.md' }] })).toEqual([]);
    expect(serviceWriteRels({ origin: 'agent', changes: [{ entity: 'topic', op: 'upsert', key: 'X/主题.md' }] }))
      .toEqual([{ rel: 'X/主题.md', prefix: false }, { rel: 'X/主题.tiptap.json', prefix: false }]);
  });

  it('运行中监听出错：关掉旧的，1 秒后重新接上并通知对账；关掉之后不再重试', () => {
    vi.useFakeTimers();
    const fake = fakeWatch();
    let attaches = 0;
    const watch: WatchFn = (root, o, cb) => {
      attaches += 1;
      return fake.watch(root, o, cb);
    };
    const batches: string[][] = [];
    const logs: string[] = [];
    let resyncs = 0;
    const handle = startWikiWatch('/w', {
      onChange: rels => batches.push(rels), onResync: () => { resyncs += 1; }, watch, log: m => logs.push(m),
    });
    fake.emit('a.md');
    fake.fail('root gone');
    expect(fake.closed.value).toBe(true);
    expect(logs.some(m => m.includes('root gone'))).toBe(true);
    vi.advanceTimersByTime(999);
    expect(attaches).toBe(1);
    vi.advanceTimersByTime(1);
    expect(attaches).toBe(2);
    expect(resyncs).toBe(1);
    // 接上之后照常报
    fake.emit('b.md');
    vi.advanceTimersByTime(300);
    // 出错之前收到的那一条照样报出去，接上之后的也报
    expect(batches).toEqual([['a.md'], ['b.md']]);
    handle!.close();
    fake.fail('again');
    vi.advanceTimersByTime(60_000);
    expect(attaches).toBe(2);
  });

  it('启动时被打断（EINTR）：不放弃，按 1、2 秒重试，接上后通知对账', () => {
    vi.useFakeTimers();
    const fake = fakeWatch();
    let calls = 0;
    const watch: WatchFn = (root, o, cb) => {
      calls += 1;
      if (calls <= 2) throw Object.assign(new Error('EINTR: interrupted system call'), { code: 'EINTR' });
      return fake.watch(root, o, cb);
    };
    let resyncs = 0;
    const logs: string[] = [];
    const handle = startWikiWatch('/w', { onChange: () => {}, onResync: () => { resyncs += 1; }, watch, log: m => logs.push(m) });
    expect(handle).not.toBeNull();
    expect(calls).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(calls).toBe(2);
    vi.advanceTimersByTime(1999);
    expect(calls).toBe(2);
    vi.advanceTimersByTime(1);
    expect(calls).toBe(3);
    expect(resyncs).toBe(1);
    expect(logs.filter(m => m.includes('retrying'))).toHaveLength(2);
    handle!.close();
  });

  it('平台不支持递归监听：返回 null、记日志，不抛', () => {
    const logs: string[] = [];
    const watch: WatchFn = () => {
      throw Object.assign(new Error('recursive not supported'), { code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' });
    };
    expect(startWikiWatch('/w', { onChange: () => {}, watch, log: m => logs.push(m) })).toBeNull();
    expect(logs).toHaveLength(1);
  });
});

describe('wikiStatPaths', () => {
  it('分出文件、文件夹、不存在', async () => {
    const root = tempRoot();
    fs.mkdirSync(path.join(root, '主题A'));
    fs.writeFileSync(path.join(root, '主题A/x.pdf'), 'abc');
    const stats = await wikiStatPaths(root, ['主题A', '主题A/x.pdf', '主题A/没有.md', '../越界']);
    expect(stats.map(s => [s.rel, s.kind])).toEqual([
      ['主题A', 'dir'], ['主题A/x.pdf', 'file'], ['主题A/没有.md', null], ['../越界', null],
    ]);
    expect(stats[1].size).toBe(3);
  });
});

describe('wikiListFiles', () => {
  it('列出文件夹底下的全部文件（任意深度），隐藏项跳过', async () => {
    const root = tempRoot();
    fs.mkdirSync(path.join(root, '论文/子'), { recursive: true });
    fs.writeFileSync(path.join(root, '论文/a.pdf'), '');
    fs.writeFileSync(path.join(root, '论文/子/b.epub'), '');
    fs.writeFileSync(path.join(root, '论文/.DS_Store'), '');
    expect((await wikiListFiles(root, '论文')).sort()).toEqual(['论文/a.pdf', '论文/子/b.epub']);
  });
});
