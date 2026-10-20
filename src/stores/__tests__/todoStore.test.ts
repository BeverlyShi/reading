// @vitest-environment node
/**
 * todoStore.test.ts — 待办的加载、串行写盘、外部改动合并与撤销（工作台首页 · 批 2）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, emptyWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  /** 文件在，但读不出来 */
  readBroken: false,
  writes: [] as string[],
  index: null as unknown as WikiIndex,
}));

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

vi.mock('@/services/wiki/wikiService', () => ({
  listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath, isDir: false })),
  readFile: async (_root: string, rel: string) => {
    await tick();
    const text = fs.files.get(rel);
    if (text === undefined || fs.readBroken) throw new Error(`读取 ${rel} 失败`);
    return text;
  },
  writeFile: vi.fn(async (_root: string, rel: string, content: string) => {
    await tick();
    fs.writes.push(content);
    fs.files.set(rel, content);
  }),
  createFile: vi.fn(async (_root: string, rel: string, content: string) => {
    if (fs.files.has(rel)) throw new Error(`${rel} 已存在`);
    fs.writes.push(content);
    fs.files.set(rel, content);
  }),
  deleteFile: vi.fn(async (_root: string, rel: string) => { fs.files.delete(rel); }),
}));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndexStore: { getState: () => ({ index: fs.index }) } }));

const { useTodoStore, __resetTodoStore } = await import('@/stores/todoStore');
const wikiService = await import('@/services/wiki/wikiService');

const FILE = '待办.md';
const store = () => useTodoStore.getState();
const texts = () => store().items.map(item => item.text);

async function load(root = '/wiki') {
  store().setRoot(root);
  await store().reload();
}

async function indexOf(files: Record<string, string>) {
  return buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath, isDir: false, mtimeMs: 1 })),
    readFile: async rel => files[rel],
  });
}

beforeEach(() => {
  fs.files.clear();
  fs.readBroken = false;
  fs.writes = [];
  fs.index = emptyWikiIndex();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 10, 0));
  __resetTodoStore();
});
afterEach(() => { vi.useRealTimers(); });

describe('加载', () => {
  it('没设根是不可用态，写操作直接拒绝', async () => {
    expect(store().status).toBe('unavailable');
    await expect(store().add('甲')).rejects.toThrow('尚未选择 Wiki 目录');
  });

  it('文件不存在 = 空列表；第一次添加时新建文件', async () => {
    await load();
    expect(store().status).toBe('ready');
    expect(store().items).toEqual([]);
    const snapshot = await store().add('  写周报 \n 给老板 ');
    expect(wikiService.createFile).toHaveBeenCalledTimes(1);
    expect(fs.files.get(FILE)).toBe('- [ ] 写周报 给老板\n');
    expect(snapshot).toEqual({ root: '/wiki', before: null, after: '- [ ] 写周报 给老板\n' });
    expect(await store().add('   ')).toBeNull();
  });

  it('读失败（文件在、读不出）进报错态，不当空列表，写操作也不会盖掉文件', async () => {
    fs.files.set(FILE, '- [ ] 用户的待办\n');
    fs.readBroken = true;
    await load();
    expect(store().status).toBe('error');
    expect(store().error).toContain('待办读取失败');
    await expect(store().add('新的')).rejects.toThrow();
    expect(wikiService.writeFile).not.toHaveBeenCalled();
    expect(wikiService.createFile).not.toHaveBeenCalled();

    fs.readBroken = false;
    await store().reload();
    expect(store().status).toBe('ready');
    expect(texts()).toEqual(['用户的待办']);
  });

  it('换根重载，旧根的条目不残留', async () => {
    fs.files.set(FILE, '- [ ] 甲\n');
    await load('/a');
    expect(texts()).toEqual(['甲']);
    store().setRoot(null);
    expect(store().status).toBe('unavailable');
    expect(store().items).toEqual([]);
  });
});

describe('写操作', () => {
  it('新条目插在第一条待办之前，手写的行原样保留', async () => {
    fs.files.set(FILE, '# 我的待办\r\n\r\n说明\r\n- [ ] 旧的\r\n');
    await load();
    await store().add('新的');
    expect(fs.files.get(FILE)).toBe('# 我的待办\r\n\r\n说明\r\n- [ ] 新的\r\n- [ ] 旧的\r\n');
    expect(texts()).toEqual(['新的', '旧的']);
  });

  it('手动勾上记当天、不带 #随主题；取消勾选清掉日期与标记', async () => {
    fs.files.set(FILE, '- [ ] 甲\n- [x] 乙 ✅ 2026-10-01 #随主题\n');
    await load();
    const [a, b] = store().items;
    await store().toggle(a.id);
    await store().toggle(b.id);
    expect(fs.files.get(FILE)).toBe('- [x] 甲 ✅ 2026-10-06\n- [ ] 乙\n');
    expect(store().items.map(item => item.id)).toEqual([a.id, b.id]);
  });

  it('关联、解除关联、删除', async () => {
    fs.index = await indexOf({ 'questions/KV cache.md': '---\nstatus: 部分回答\n---\n' });
    fs.files.set(FILE, '- [ ] 甲\n- [ ] 乙\n');
    await load();
    const [a, b] = store().items;
    await store().linkTopic(a.id, 'questions/KV cache.md');
    expect(fs.files.get(FILE)).toBe('- [ ] 甲 [[KV cache]]\n- [ ] 乙\n');
    await store().unlink(a.id);
    expect(fs.files.get(FILE)).toBe('- [ ] 甲\n- [ ] 乙\n');
    await store().remove(b.id);
    expect(fs.files.get(FILE)).toBe('- [ ] 甲\n');
    expect(await store().remove(b.id)).toBeNull();
  });

  it('连点不乱序：不等前一个落盘就连发，按发起顺序一个个读改写', async () => {
    await load();
    const jobs = [store().add('一'), store().add('二'), store().add('三')];
    await Promise.all(jobs);
    expect(texts()).toEqual(['三', '二', '一']);
    const [c] = store().items;
    await Promise.all([store().toggle(c.id), store().toggle(c.id), store().remove(c.id)]);
    expect(fs.files.get(FILE)).toBe('- [ ] 二\n- [ ] 一\n');
  });

  it('写前重读：外部编辑器改过的行保留，界面手里的 id 照样认得；被外部改掉的那条找不到就不动', async () => {
    fs.files.set(FILE, '- [ ] 甲\n- [ ] 乙\n');
    await load();
    const [a, b] = store().items;
    fs.files.set(FILE, '- [ ] 外部加的\n- [ ] 甲\n随手记一笔\n- [ ] 乙（外部改过）\n');
    await store().toggle(a.id);
    expect(fs.files.get(FILE)).toBe('- [ ] 外部加的\n- [x] 甲 ✅ 2026-10-06\n随手记一笔\n- [ ] 乙（外部改过）\n');
    expect(texts()).toEqual(['外部加的', '甲', '乙（外部改过）']);
    fs.writes = [];
    expect(await store().toggle(b.id)).toBeNull();
    expect(fs.writes).toEqual([]);
  });
});

describe('随主题完成', () => {
  it('关联到该主题的未完成待办全部勾上、记 #随主题；已完成的、别的主题的、找不到主题的不动', async () => {
    fs.index = await indexOf({
      'questions/甲.md': '---\nstatus: 已回答\n---\n',
      'questions/乙.md': '---\nstatus: 部分回答\n---\n',
    });
    fs.files.set(FILE, [
      '- [ ] 一 [[甲]]',
      '- [ ] 二 [[questions/甲|别名]]',
      '- [x] 三 [[甲]] ✅ 2026-10-01',
      '- [ ] 四 [[乙]]',
      '- [ ] 五 [[已删的主题]]',
      '',
    ].join('\n'));
    await load();
    const snapshot = await store().completeByTopic('questions/甲.md');
    expect(fs.files.get(FILE)).toBe([
      '- [x] 一 [[甲]] ✅ 2026-10-06 #随主题',
      '- [x] 二 [[questions/甲|别名]] ✅ 2026-10-06 #随主题',
      '- [x] 三 [[甲]] ✅ 2026-10-01',
      '- [ ] 四 [[乙]]',
      '- [ ] 五 [[已删的主题]]',
      '',
    ].join('\n'));
    expect(snapshot?.after).toBe(fs.files.get(FILE));
    expect(await store().completeByTopic('questions/甲.md')).toBeNull();
  });
});

describe('撤销', () => {
  it('盘上还是操作后的那份才恢复；之后又有改动就不盖；依次撤销仍成立', async () => {
    fs.files.set(FILE, '- [ ] 甲\n- [ ] 乙\n');
    await load();
    const [a, b] = store().items;
    const first = (await store().remove(a.id))!;
    const second = (await store().remove(b.id))!;
    expect(fs.files.get(FILE)).toBe('');

    expect(await store().restore(first)).toBe(false);
    expect(fs.files.get(FILE)).toBe('');
    expect(await store().restore(second)).toBe(true);
    expect(await store().restore(first)).toBe(true);
    expect(fs.files.get(FILE)).toBe('- [ ] 甲\n- [ ] 乙\n');
    expect(texts()).toEqual(['甲', '乙']);
  });

  it('撤销第一次添加（原来没有文件）= 删掉文件', async () => {
    await load();
    const snapshot = (await store().add('甲'))!;
    expect(await store().restore(snapshot)).toBe(true);
    expect(fs.files.has(FILE)).toBe(false);
    expect(store().items).toEqual([]);
  });
});
