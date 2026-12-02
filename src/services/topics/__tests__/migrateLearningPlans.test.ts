/**
 * 学习计划装进计划文件夹：老结构自动迁移（文件位置、数据、进度、page、链接）、只迁一次、中途失败不丢数据、改名后对回登记表
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  dirs: new Set<string>(),
  /** 写到这些 rel 时报错（模拟写盘失败） */
  failWrites: new Set<string>(),
  /** 下一次 relocate 报错（模拟挪动失败） */
  failRelocate: false,
}));

const under = (rel: string, dir: string) => rel === dir || rel.startsWith(`${dir}/`);

vi.mock('@/services/wiki/wikiService', () => ({
  statPaths: async (_root: string, rels: string[]) => rels.map(rel => ({
    rel, kind: disk.files.has(rel) ? 'file' : disk.dirs.has(rel) ? 'dir' : null, size: null, mtimeMs: null,
  })),
  readFile: async (_root: string, rel: string) => {
    const text = disk.files.get(rel);
    if (text === undefined) throw new Error(`读取 ${rel} 失败`);
    return text;
  },
  writeFile: async (_root: string, rel: string, content: string) => {
    if (disk.failWrites.has(rel)) throw new Error(`写入 ${rel} 失败`);
    disk.files.set(rel, content);
  },
  ensureDir: async (_root: string, dir: string) => { disk.dirs.add(dir); },
  moveEntry: async (_root: string, from: string, to: string) => {
    if (disk.files.has(to)) throw new Error(`${to} 已存在`);
    const text = disk.files.get(from);
    if (text === undefined) throw new Error(`${from} 不存在`);
    disk.files.delete(from);
    disk.files.set(to, text);
  },
  commitWiki: vi.fn(async () => {}),
  deleteFile: async () => {},
  removeDir: async () => true,
}));

/** 假的 relocate：在内存盘上挪，再用真的 rewritePathRefsInText 改正文里写死路径的链接（同 relocate 的改写） */
vi.mock('@/services/wiki/relocate', async () => {
  const { rewritePathRefsInText } = await vi.importActual<typeof import('@/services/wiki/relocate')>('@/services/wiki/relocate');
  return {
    relocate: vi.fn(async (_root: string, moves: Array<{ from: string; to: string }>, opts?: { onDone?: (done: Array<{ from: string; to: string }>) => void }) => {
      if (disk.failRelocate) {
        disk.failRelocate = false;
        opts?.onDone?.([]);
        throw new Error('挪动失败');
      }
      const pages: Array<{ from: string; to: string }> = [];
      for (const { from, to } of moves) {
        for (const rel of [...disk.files.keys()]) {
          if (!under(rel, from)) continue;
          const next = to + rel.slice(from.length);
          disk.files.set(next, disk.files.get(rel)!);
          disk.files.delete(rel);
          pages.push({ from: rel, to: next });
        }
        for (const dir of [...disk.dirs]) {
          if (!under(dir, from)) continue;
          disk.dirs.delete(dir);
          disk.dirs.add(to + dir.slice(from.length));
        }
      }
      for (const [rel, text] of disk.files) {
        if (rel.endsWith('.md')) disk.files.set(rel, pages.reduce((acc, pair) => rewritePathRefsInText(acc, pair.from, pair.to), text));
      }
      opts?.onDone?.(moves);
      return moves;
    }),
  };
});
vi.mock('@/stores/bookStore', () => ({ useBookStore: { getState: () => ({ books: [] }) } }));
vi.mock('@/stores/photoStore', () => ({ usePhotoStore: { getState: () => ({ forgetAlbums: () => {} }) } }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndexStore: { getState: () => ({ index: emptyIndex() }) } }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ tree: [] }) } }));

function emptyIndex(): WikiIndex {
  return { byRel: new Map(), byType: {}, backlinks: new Map(), sourceRefs: new Map(), warnings: [] } as unknown as WikiIndex;
}

const { __resetTopicData, getTopicDataChanges, reloadTopicDataFile } = await import('@/services/wiki/topicData');
const {
  migrateLegacyPlan, planIdFor, planNameFromGuide, reconcilePlanFolders,
} = await import('../migrateLearningPlans');

const ROOT = '/wiki';

/** 内存盘 → 文件树：非隐藏的文件夹与 .md */
function tree(): WikiEntry[] {
  const dirs = new Set<string>();
  const out: WikiEntry[] = [];
  const visible = (rel: string) => !rel.split('/').some(seg => seg.startsWith('.'));
  for (const dir of disk.dirs) if (visible(dir)) dirs.add(dir);
  for (const rel of disk.files.keys()) {
    if (!visible(rel)) continue;
    const segs = rel.split('/');
    for (let i = 1; i < segs.length; i++) dirs.add(segs.slice(0, i).join('/'));
    if (rel.endsWith('.md')) out.push({ relPath: rel, name: segs[segs.length - 1], isDir: false });
  }
  for (const dir of dirs) out.push({ relPath: dir, name: dir.split('/').pop()!, isDir: true });
  return out;
}

const ctx = () => ({ tree: tree(), index: emptyIndex() });
const json = (rel: string) => JSON.parse(disk.files.get(rel)!);

const fence = (title: string, component: string) => [
  `\`\`\`reading-module {"version":1,"title":"${title}","format":"react","layout":"block","width":100,"id":"${title}","permissions":["data"]}`,
  `import { ${component} } from "@/components/plan"`,
  '',
  `export default function M() {`,
  `  return <${component} />`,
  '}',
  '```',
].join('\n');

const LEGACY_PLAN = {
  startDate: '2026-12-07',
  hoursPerWeek: 6,
  units: [
    { id: 'u1', title: '推理', hours: 6, page: '01 推理/01 推理.md' },
    { id: 'u2', title: '调度', hours: 6, page: '/02 调度/02 调度.md' },
    { id: 'u3', title: '还没拆', hours: 6 },
  ],
};
const LEGACY_PROGRESS = { 'grade-u1': { status: 'done', result: { verdict: 'pass' } }, 'manual-u2': { at: 1 } };

function seedLegacy() {
  disk.files.set('AI/Agent Infra 学习指南.md', `目标一句话。\n\n${fence('overview', 'PlanOverview')}\n\n- [[AI/01 推理/01 推理]]\n`);
  disk.files.set('AI/01 推理/01 推理.md', `${fence('goals', 'UnitGoals')}\n`);
  disk.files.set('AI/01 推理/笔记.md', '我的笔记');
  disk.files.set('AI/02 调度/02 调度.md', `${fence('goals', 'UnitGoals')}\n`);
  disk.files.set('AI/别的页.md', '看 [[AI/02 调度/02 调度]]，也看 [[AI/Agent Infra 学习指南]]');
  disk.files.set('AI/资料/论文.md', '不属于计划');
  disk.files.set('AI/.data/plan.json', `${JSON.stringify(LEGACY_PLAN, null, 2)}\n`);
  disk.files.set('AI/.data/progress.json', `${JSON.stringify(LEGACY_PROGRESS, null, 2)}\n`);
}

beforeEach(() => {
  __resetTopicData();
  disk.files.clear();
  disk.dirs.clear();
  disk.failWrites.clear();
  disk.failRelocate = false;
});

describe('计划名与 id', () => {
  it('学习指南名去掉末尾「指南」；空的或只剩「学习」叫「学习计划」', () => {
    expect(planNameFromGuide('Agent Infra 学习指南')).toBe('Agent Infra 学习');
    expect(planNameFromGuide('Rust 指南')).toBe('Rust');
    expect(planNameFromGuide('学习指南')).toBe('学习计划');
    expect(planNameFromGuide('指南')).toBe('学习计划');
    expect(planNameFromGuide(null)).toBe('学习计划');
  });

  it('id 取英文与数字，没有就 plan，撞了加 -2', () => {
    expect(planIdFor('Agent Infra 学习', new Set())).toBe('agent-infra');
    expect(planIdFor('学习计划', new Set())).toBe('plan');
    expect(planIdFor('Agent Infra 学习', new Set(['agent-infra']))).toBe('agent-infra-2');
  });
});

describe('迁移老计划', () => {
  it('学习指南与单元文件夹挪进计划文件夹，数据换名、page 相对计划文件夹、进度原样，链接跟着改，老数据留 .bak', async () => {
    seedLegacy();
    const result = await migrateLegacyPlan(ROOT, 'AI', ctx());
    expect(result).toEqual({ topic: 'AI', folder: 'Agent Infra 学习', id: 'agent-infra' });

    // 文件位置：学习指南不改名；单元文件夹整个挪（笔记跟着走）；无关的不动
    expect([...disk.files.keys()].filter(rel => rel.endsWith('.md')).sort()).toEqual([
      'AI/Agent Infra 学习/01 推理/01 推理.md',
      'AI/Agent Infra 学习/01 推理/笔记.md',
      'AI/Agent Infra 学习/02 调度/02 调度.md',
      'AI/Agent Infra 学习/Agent Infra 学习指南.md',
      'AI/别的页.md',
      'AI/资料/论文.md',
    ]);
    // 数据：登记表、计划（page 相对计划文件夹）、进度原样
    expect(json('AI/.data/plans.json')).toEqual({ plans: [{ id: 'agent-infra', folder: 'Agent Infra 学习' }] });
    expect(json('AI/.data/plan-agent-infra.json')).toEqual({
      ...LEGACY_PLAN,
      units: [LEGACY_PLAN.units[0], { ...LEGACY_PLAN.units[1], page: '02 调度/02 调度.md' }, LEGACY_PLAN.units[2]],
    });
    expect(json('AI/.data/progress-agent-infra.json')).toEqual(LEGACY_PROGRESS);
    // 老数据改名 .bak，内容原样
    expect(disk.files.has('AI/.data/plan.json')).toBe(false);
    expect(disk.files.has('AI/.data/progress.json')).toBe(false);
    expect(JSON.parse(disk.files.get('AI/.data/plan.json.bak')!)).toEqual(LEGACY_PLAN);
    expect(JSON.parse(disk.files.get('AI/.data/progress.json.bak')!)).toEqual(LEGACY_PROGRESS);
    // 链接
    expect(disk.files.get('AI/别的页.md')).toBe('看 [[AI/Agent Infra 学习/02 调度/02 调度]]，也看 [[AI/Agent Infra 学习/Agent Infra 学习指南]]');
    expect(disk.files.get('AI/Agent Infra 学习/Agent Infra 学习指南.md')).toContain('[[AI/Agent Infra 学习/01 推理/01 推理]]');
  });

  it('学习指南在主题的子文件夹里：计划文件夹建在那一层，只挪指南和单元，不把那一层整个挪走', async () => {
    const plan = {
      startDate: '2026-12-07', hoursPerWeek: 8,
      units: [
        { id: 'u1', title: 'Runtime', hours: 8, page: 'agent学习/01 Runtime/01 Runtime.md' },
        { id: 'u2', title: 'Harness', hours: 8, page: 'agent学习/02 Harness/02 Harness.md' },
        { id: 'u3', title: '还没拆', hours: 8 },
      ],
    };
    disk.files.set('学习/agent学习/Agent Infra 学习指南.md', `${fence('overview', 'PlanOverview')}\n`);
    disk.files.set('学习/agent学习/01 Runtime/01 Runtime.md', `${fence('goals', 'UnitGoals')}\n`);
    disk.files.set('学习/agent学习/02 Harness/02 Harness.md', `${fence('goals', 'UnitGoals')}\n`);
    disk.files.set('学习/agent学习/沙箱设计.md', '用户自己的笔记');
    disk.files.set('学习/agent学习/agent catch up/a.md', '用户自己的文件夹');
    disk.files.set('学习/关于画布.md', '主题根的笔记');
    disk.files.set('学习/.data/plan.json', `${JSON.stringify(plan, null, 2)}\n`);

    const result = await migrateLegacyPlan(ROOT, '学习', ctx());
    expect(result).toEqual({ topic: '学习', folder: 'agent学习/Agent Infra 学习', id: 'agent-infra' });
    expect([...disk.files.keys()].filter(rel => rel.endsWith('.md')).sort()).toEqual([
      '学习/agent学习/Agent Infra 学习/01 Runtime/01 Runtime.md',
      '学习/agent学习/Agent Infra 学习/02 Harness/02 Harness.md',
      '学习/agent学习/Agent Infra 学习/Agent Infra 学习指南.md',
      '学习/agent学习/agent catch up/a.md',
      '学习/agent学习/沙箱设计.md',
      '学习/关于画布.md',
    ]);
    expect(json('学习/.data/plan-agent-infra.json').units.map((u: { page?: string }) => u.page))
      .toEqual(['01 Runtime/01 Runtime.md', '02 Harness/02 Harness.md', undefined]);
  });

  it('找不到学习指南、单元在子文件夹里：计划文件夹建在单元的上一层', async () => {
    disk.files.set('学习/agent学习/01 Runtime/01 Runtime.md', 'x');
    disk.files.set('学习/agent学习/02 Harness/02 Harness.md', 'x');
    disk.files.set('学习/agent学习/沙箱设计.md', '用户自己的笔记');
    disk.files.set('学习/.data/plan.json', JSON.stringify({ units: [
      { id: 'u1', page: 'agent学习/01 Runtime/01 Runtime.md' }, { id: 'u2', page: 'agent学习/02 Harness/02 Harness.md' },
    ] }));
    const result = await migrateLegacyPlan(ROOT, '学习', ctx());
    expect(result?.folder).toBe('agent学习/学习计划');
    expect(disk.files.has('学习/agent学习/沙箱设计.md')).toBe(true);
    expect(disk.files.has('学习/agent学习/学习计划/01 Runtime/01 Runtime.md')).toBe(true);
  });

  it('只迁一次：再迁什么都不做；同时触发两次也只迁一份', async () => {
    seedLegacy();
    const [a, b] = await Promise.all([migrateLegacyPlan(ROOT, 'AI', ctx()), migrateLegacyPlan(ROOT, 'AI', ctx())]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const snapshot = new Map(disk.files);
    expect(await migrateLegacyPlan(ROOT, 'AI', ctx())).toBeNull();
    expect(disk.files).toEqual(snapshot);
    expect(json('AI/.data/plans.json').plans).toHaveLength(1);
  });

  it('没有老计划的主题不动', async () => {
    disk.files.set('AI/页.md', 'x');
    expect(await migrateLegacyPlan(ROOT, 'AI', ctx())).toBeNull();
    expect(disk.files.has('AI/.data/plans.json')).toBe(false);
  });

  it('老数据坏了：报错，什么都不动', async () => {
    seedLegacy();
    disk.files.set('AI/.data/plan.json', '{坏了');
    const before = new Map(disk.files);
    await expect(migrateLegacyPlan(ROOT, 'AI', ctx())).rejects.toThrow();
    expect(disk.files).toEqual(before);
  });

  it('新数据写不进去：报错，老数据和页面都在原处', async () => {
    seedLegacy();
    disk.failWrites.add('AI/.data/progress-agent-infra.json');
    await expect(migrateLegacyPlan(ROOT, 'AI', ctx())).rejects.toThrow();
    expect(json('AI/.data/plan.json')).toEqual(LEGACY_PLAN);
    expect(json('AI/.data/progress.json')).toEqual(LEGACY_PROGRESS);
    expect(disk.files.has('AI/Agent Infra 学习指南.md')).toBe(true);
    expect(disk.files.has('AI/01 推理/01 推理.md')).toBe(true);
  });

  it('挪动中途失败：老数据还在；下次接着迁，用同一个文件夹，不另建「 2」', async () => {
    seedLegacy();
    disk.failRelocate = true;
    await expect(migrateLegacyPlan(ROOT, 'AI', ctx())).rejects.toThrow();
    expect(json('AI/.data/plan.json')).toEqual(LEGACY_PLAN);
    expect(json('AI/.data/progress.json')).toEqual(LEGACY_PROGRESS);
    expect(json('AI/.data/plans.json')).toEqual({ plans: [{ id: 'agent-infra', folder: 'Agent Infra 学习', migrating: true }] });

    const result = await migrateLegacyPlan(ROOT, 'AI', ctx());
    expect(result).toEqual({ topic: 'AI', folder: 'Agent Infra 学习', id: 'agent-infra' });
    expect(json('AI/.data/plans.json')).toEqual({ plans: [{ id: 'agent-infra', folder: 'Agent Infra 学习' }] });
    expect(disk.files.has('AI/Agent Infra 学习/Agent Infra 学习指南.md')).toBe(true);
    expect(disk.files.has('AI/Agent Infra 学习/01 推理/01 推理.md')).toBe(true);
    expect(json('AI/.data/progress-agent-infra.json')).toEqual(LEGACY_PROGRESS);
    expect(tree().some(entry => entry.relPath === 'AI/Agent Infra 学习 2')).toBe(false);
  });

  it('计划文件夹重名加「 2」；已有别的计划时 id 不撞', async () => {
    seedLegacy();
    disk.dirs.add('AI/Agent Infra 学习');
    disk.files.set('AI/.data/plans.json', JSON.stringify({ plans: [{ id: 'agent-infra', folder: 'Agent Infra 学习' }] }));
    const result = await migrateLegacyPlan(ROOT, 'AI', ctx());
    expect(result).toEqual({ topic: 'AI', folder: 'Agent Infra 学习 2', id: 'agent-infra-2' });
    expect(json('AI/.data/plans.json').plans).toEqual([
      { id: 'agent-infra', folder: 'Agent Infra 学习' },
      { id: 'agent-infra-2', folder: 'Agent Infra 学习 2' },
    ]);
    expect(disk.files.has('AI/Agent Infra 学习 2/02 调度/02 调度.md')).toBe(true);
  });

  it('找不到学习指南：叫「学习计划」，单元照挪', async () => {
    seedLegacy();
    disk.files.delete('AI/Agent Infra 学习指南.md');
    expect(await migrateLegacyPlan(ROOT, 'AI', ctx())).toEqual({ topic: 'AI', folder: '学习计划', id: 'plan' });
    expect(disk.files.has('AI/学习计划/01 推理/01 推理.md')).toBe(true);
  });

  it('打开过老数据的模块：老数据挪走不算助手改的，不出批注卡', async () => {
    seedLegacy();
    await migrateLegacyPlan(ROOT, 'AI', ctx());
    await reloadTopicDataFile(ROOT, 'AI/.data/plan.json');
    await reloadTopicDataFile(ROOT, 'AI/.data/progress.json');
    expect(getTopicDataChanges()).toEqual([]);
  });
});

describe('计划文件夹改名后对回登记表', () => {
  it('登记的文件夹不在了：找装着这份计划单元页的文件夹，改登记；找不到不动', async () => {
    disk.files.set('AI/.data/plans.json', JSON.stringify({ plans: [{ id: 'a', folder: '旧名' }, { id: 'b', folder: '没了' }] }));
    disk.files.set('AI/.data/plan-a.json', JSON.stringify({ units: [{ id: 'u1', title: 'x', hours: 1, page: '01 x/01 x.md' }] }));
    disk.files.set('AI/.data/plan-b.json', JSON.stringify({ units: [{ id: 'u1', title: 'y', hours: 1, page: '01 y/01 y.md' }] }));
    disk.files.set('AI/新名/学习指南.md', 'x');
    disk.files.set('AI/新名/01 x/01 x.md', 'x');
    expect(await reconcilePlanFolders(ROOT, 'AI', tree())).toBe(1);
    expect(json('AI/.data/plans.json').plans).toEqual([{ id: 'a', folder: '新名' }, { id: 'b', folder: '没了' }]);
    expect(await reconcilePlanFolders(ROOT, 'AI', tree())).toBe(0);
  });
});
