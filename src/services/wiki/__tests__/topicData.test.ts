// @vitest-environment node
/**
 * topicData.test.ts — 主题共享数据：读（不存在 / 坏了）、按主题 + 名字串行写、写前读盘、写后广播、外部改动重读广播（学习路线 · 批 0）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  dirs: new Set<string>(),
  /** 正在写的份数（看串行） */
  writing: 0,
  maxWriting: 0,
  log: [] as string[],
}));

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

vi.mock('@/services/wiki/wikiService', () => ({
  statPaths: async (_root: string, rels: string[]) => rels.map(rel => ({ rel, kind: disk.files.has(rel) ? 'file' : null, size: null, mtimeMs: null })),
  readFile: async (_root: string, rel: string) => {
    await tick();
    disk.log.push(`read ${rel}`);
    const text = disk.files.get(rel);
    if (text === undefined) throw new Error(`读取 ${rel} 失败`);
    return text;
  },
  ensureDir: vi.fn(async (_root: string, dir: string) => { disk.dirs.add(dir); }),
  writeFile: vi.fn(async (_root: string, rel: string, content: string) => {
    disk.writing += 1;
    disk.maxWriting = Math.max(disk.maxWriting, disk.writing);
    await tick();
    await tick();
    disk.log.push(`write ${rel}`);
    disk.files.set(rel, content);
    disk.writing -= 1;
  }),
}));

const {
  __resetTopicData, getTopicDataChanges, keepTopicDataChange, readTopicData, reloadTopicDataFile, revertTopicDataChange,
  subscribeTopicData, updateTopicData, writeTopicData,
} = await import('../topicData');
const { ensureDir, writeFile } = await import('@/services/wiki/wikiService');

beforeEach(() => {
  __resetTopicData();
  disk.files.clear();
  disk.dirs.clear();
  disk.writing = 0;
  disk.maxWriting = 0;
  disk.log = [];
  vi.mocked(writeFile).mockClear();
  vi.mocked(ensureDir).mockClear();
});

describe('读', () => {
  it('不存在返回 null；存在就解析；坏了报错不当空值', async () => {
    expect(await readTopicData('/r', 'AI', 'plan')).toBeNull();
    disk.files.set('AI/.data/plan.json', '{"n":1}');
    expect(await readTopicData('/r', 'AI', 'plan')).toEqual({ n: 1 });
    disk.files.set('AI/.data/bad.json', '[1]');
    await expect(readTopicData('/r', 'AI', 'bad')).rejects.toThrow();
    disk.files.set('AI/.data/broken.json', '{');
    await expect(readTopicData('/r', 'AI', 'broken')).rejects.toThrow();
    await expect(readTopicData('/r', 'AI', 'Bad Name')).rejects.toThrow();
  });
});

describe('写', () => {
  it('同一份串行写，写前读盘；第一次写先建 .data；最后一次赢', async () => {
    await Promise.all([1, 2, 3].map(n => writeTopicData('/r', 'AI', 'plan', { n })));
    expect(disk.maxWriting).toBe(1);
    // 第一次盘上还没有（看过不在就不读）
    expect(disk.log).toEqual([
      'write AI/.data/plan.json',
      'read AI/.data/plan.json',
      'write AI/.data/plan.json',
      'read AI/.data/plan.json',
      'write AI/.data/plan.json',
    ]);
    expect(ensureDir).toHaveBeenCalledTimes(1);
    expect(ensureDir).toHaveBeenCalledWith('/r', 'AI/.data');
    expect(JSON.parse(disk.files.get('AI/.data/plan.json')!)).toEqual({ n: 3 });
  });

  it('内容没变不写盘（不多一次提交），照样广播', async () => {
    const seen = vi.fn();
    subscribeTopicData('/r', 'AI', seen);
    await writeTopicData('/r', 'AI', 'plan', { n: 1 });
    await writeTopicData('/r', 'AI', 'plan', { n: 1 });
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it('不是 JSON 对象或超过 256 KB 拒写', async () => {
    await expect(writeTopicData('/r', 'AI', 'plan', [] as unknown as Record<string, unknown>)).rejects.toThrow();
    await expect(writeTopicData('/r', 'AI', 'plan', { big: 'x'.repeat(256 * 1024) })).rejects.toThrow();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('写失败不堵队列', async () => {
    vi.mocked(writeFile).mockRejectedValueOnce(new Error('磁盘满'));
    await expect(writeTopicData('/r', 'AI', 'plan', { n: 1 })).rejects.toThrow('磁盘满');
    await writeTopicData('/r', 'AI', 'plan', { n: 2 });
    expect(JSON.parse(disk.files.get('AI/.data/plan.json')!)).toEqual({ n: 2 });
  });
});

describe('读盘再改（updateTopicData）', () => {
  it('与整体写入同一条队列：每次拿到的是排到它时盘上的那份，改动不互相覆盖', async () => {
    await Promise.all([
      updateTopicData('/r', 'AI', 'plan', cur => ({ ...cur, a: 1 })),
      writeTopicData('/r', 'AI', 'plan', { b: 2 }),
      updateTopicData('/r', 'AI', 'plan', cur => ({ ...cur, c: 3 })),
    ]);
    expect(disk.maxWriting).toBe(1);
    expect(JSON.parse(disk.files.get('AI/.data/plan.json')!)).toEqual({ b: 2, c: 3 });
  });

  it('不存在时拿到 null；返回写进去的值并广播', async () => {
    const seen = vi.fn();
    subscribeTopicData('/r', 'AI', seen);
    const update = vi.fn((cur: Record<string, unknown> | null) => ({ ...(cur ?? {}), n: 1 }));
    expect(await updateTopicData('/r', 'AI', 'plan', update)).toEqual({ n: 1 });
    expect(update).toHaveBeenCalledWith(null);
    expect(seen).toHaveBeenCalledWith('plan', { n: 1 });
  });

  it('盘上的坏了、改出来的不合法：失败不写，队列照常往下走', async () => {
    disk.files.set('AI/.data/plan.json', '{');
    await expect(updateTopicData('/r', 'AI', 'plan', cur => ({ ...cur }))).rejects.toThrow();
    disk.files.set('AI/.data/plan.json', '{"n":1}');
    await expect(updateTopicData('/r', 'AI', 'plan', () => ({ big: 'x'.repeat(256 * 1024) }))).rejects.toThrow();
    expect(writeFile).not.toHaveBeenCalled();
    await updateTopicData('/r', 'AI', 'plan', cur => ({ ...cur, m: 2 }));
    expect(JSON.parse(disk.files.get('AI/.data/plan.json')!)).toEqual({ n: 1, m: 2 });
    await expect(updateTopicData('/r', 'AI', 'Bad Name', cur => ({ ...cur }))).rejects.toThrow();
  });
});

describe('广播', () => {
  it('写成功后通知同主题的订阅者，别的主题、退订的收不到', async () => {
    const a = vi.fn();
    const b = vi.fn();
    const other = vi.fn();
    subscribeTopicData('/r', 'AI', a);
    const offB = subscribeTopicData('/r', 'AI', b);
    subscribeTopicData('/r', '历史', other);
    await writeTopicData('/r', 'AI', 'plan', { n: 1 });
    expect(a).toHaveBeenCalledWith('plan', { n: 1 });
    expect(b).toHaveBeenCalledWith('plan', { n: 1 });
    expect(other).not.toHaveBeenCalled();
    offB();
    await writeTopicData('/r', 'AI', 'plan', { n: 2 });
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('外部改动重读后广播；文件没了广播 null；坏了不广播；不是共享数据不理', async () => {
    const seen = vi.fn();
    subscribeTopicData('/r', 'AI', seen);
    disk.files.set('AI/.data/plan.json', '{"n":5}');
    await reloadTopicDataFile('/r', 'AI/.data/plan.json');
    expect(seen).toHaveBeenLastCalledWith('plan', { n: 5 });
    disk.files.delete('AI/.data/plan.json');
    await reloadTopicDataFile('/r', 'AI/.data/plan.json');
    expect(seen).toHaveBeenLastCalledWith('plan', null);
    disk.files.set('AI/.data/plan.json', '{');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await reloadTopicDataFile('/r', 'AI/.data/plan.json');
    await reloadTopicDataFile('/r', 'AI/笔记.md');
    warn.mockRestore();
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe('外部改动批注', () => {
  const REL = 'AI/.data/plan.json';
  const put = (value: unknown) => disk.files.set(REL, `${JSON.stringify(value, null, 2)}\n`);

  it('自己写的回声不算；app 读过之后文件被外部改了，记一条改动（改前、改后、改了哪些键）', async () => {
    await writeTopicData('/r', 'AI', 'plan', { hoursPerWeek: 6, units: [] });
    await reloadTopicDataFile('/r', REL);
    expect(getTopicDataChanges()).toEqual([]);

    put({ hoursPerWeek: 6, units: [{ id: 'u1' }], startDate: '2026-12-07' });
    await reloadTopicDataFile('/r', REL);
    expect(getTopicDataChanges()).toEqual([expect.objectContaining({
      topic: 'AI', name: 'plan', before: { hoursPerWeek: 6, units: [] }, keys: ['units', 'startDate'],
    })]);

    // 又改了一次：改前那份留最早的
    put({ hoursPerWeek: 4, units: [{ id: 'u1' }], startDate: '2026-12-07' });
    await reloadTopicDataFile('/r', REL);
    const changes = getTopicDataChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0].before).toEqual({ hoursPerWeek: 6, units: [] });
    expect(changes[0].keys).toEqual(['hoursPerWeek', 'units', 'startDate']);

    keepTopicDataChange(changes[0]);
    expect(getTopicDataChanges()).toEqual([]);
  });

  it('app 没读过的数据被改了不出卡（不知道改前是什么）', async () => {
    put({ a: 1 });
    await reloadTopicDataFile('/r', REL);
    expect(getTopicDataChanges()).toEqual([]);
  });

  it('撤销把改前那份写回去，写回的回声不再记改动', async () => {
    put({ a: 1 });
    await readTopicData('/r', 'AI', 'plan');
    put({ a: 2 });
    await reloadTopicDataFile('/r', REL);
    await revertTopicDataChange(getTopicDataChanges()[0]);
    expect(JSON.parse(disk.files.get(REL)!)).toEqual({ a: 1 });
    expect(getTopicDataChanges()).toEqual([]);
    await reloadTopicDataFile('/r', REL);
    expect(getTopicDataChanges()).toEqual([]);
  });
});
