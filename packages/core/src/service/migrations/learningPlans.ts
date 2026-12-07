/**
 * 内容版本 4：学习计划装进计划文件夹（老结构迁新结构），以及计划文件夹改名、挪动后对回登记表。
 * 原界面实现：src/services/topics/migrateLearningPlans.ts（useLearningPlanMigration 挂在 App 上），口径照搬：
 *
 * 老结构：计划直接建在主题根——学习指南 `<主题>/xx 学习指南.md`、单元 `<主题>/01 xx/01 xx.md`，
 * 数据 `<主题>/.data/plan.json`、`progress.json`。
 * 新结构：`<主题>/<计划名>/` 里放学习指南与单元文件夹；数据 `plan-<id>`、`progress-<id>`（仍在主题的 .data 下），
 * 登记表 `plans` 记 id → 计划文件夹（形状与找计划的规则见 core 的 wikiModuleSpec）。
 *
 * 迁一个主题 = 一条写入事务（任务 14a 的规划器 + 意图日志，要么全成要么全回滚）：
 *   1. 读老 plan / progress / 登记表；坏了抛错，什么都不动。
 *   2. 计划文件夹：登记表里有带 migrating 的一条（界面版迁到一半留下的）就接着用；否则找学习指南（引用了 PlanOverview /
 *      PlanUnits 的那页，浅的优先），文件名去掉末尾「指南」是计划名（空的或只剩「学习」叫「学习计划」），重名加「 2」；
 *      id 取计划名里的英文与数字，撞了加 -2（登记表外还留着同名数据的也算撞）。
 *   3. 学习指南、各单元页的顶层文件夹（单元页直接在主题根的就是页本身）挪进计划文件夹（planMoveEntries：撞名改名、
 *      写死路径的链接跟着改、状态改键）。撞名被改了名的，page 跟着改。
 *   4. 写新数据（已写过的不覆盖）与登记表（不再带 migrating：事务本身就是原子的）。
 *   5. 老数据改名成 `.bak`（已有就 .bak2…；留一份原样的，出了岔子还找得回）。
 *
 * 对回登记表（每次跑都做，也在有挪动 / 改名时做）：登记的计划文件夹在盘上找不到了，就在主题里找装着这份计划
 * 单元页的文件夹（`<文件夹>/<单元 page>` 存在），恰好一个就改登记。
 *
 * 和界面版的差别：界面里打开着的模块读数据时记的「已知值」不在服务里，老数据改名 `.bak` 时界面可能当成外部删除出一张批注卡
 * （只在迁移那一刻正开着这个主题的计划模块时；启动时迁移跑在界面打开页面之前）。
 */
import { findModuleFences, parseIndentedModuleFence } from '../../wikiModuleFence.js';
import {
  LEGACY_PLAN_DATA,
  LEGACY_PROGRESS_DATA,
  PLAN_COMPONENTS_IMPORT,
  PLAN_REGISTRY_DATA,
  parsePlanRegistry,
  planDataNames,
  topicDataRel,
  type PlanEntry,
} from '../../wikiModuleSpec.js';
import { planMoveEntries, type FileEntry } from '../../wikiWrite/commands.js';
import type { Planner, PlanTreeEntry } from '../../wikiWrite/planner.js';
import type { ContentMigration, MigrationContext } from './types.js';

/** 迁移那一次提交的说明：写进用户 wiki 的 git 历史 */
export const PLAN_MIGRATION_COMMIT = 'wiki: 学习计划装进计划文件夹（迁移）'; // i18n-exception: git 提交信息是数据不是界面
const RECONCILE_COMMIT = 'wiki: 计划文件夹对回登记表'; // i18n-exception: git 提交信息是数据不是界面
/** 找不到学习指南、或指南名去掉「指南」后没剩下什么时的计划名 */
const DEFAULT_PLAN_NAME = '学习计划'; // i18n-exception: 落盘的文件夹名，方案定的就是这个名字

type DataValue = Record<string, unknown>;

const baseName = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1);
const dirOf = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const mdRel = (rel: string) => (/\.md$/i.test(rel) ? rel : `${rel}.md`);
const cleanPage = (page: string) => page.trim().replace(/^\/+/, '');

// ── 纯规则 ─────────────────────────────────────────────────────────────────

/** 学习指南文件名 → 计划名：去掉末尾「指南」；剩下空的或只剩「学习」叫「学习计划」 */
export function planNameFromGuide(title: string | null): string {
  if (!title) return DEFAULT_PLAN_NAME;
  const rest = title.trim().replace(/指南$/, '').trim(); // i18n-exception: 按落盘文件名里的中文字样认学习指南
  return !rest || rest === '学习' ? DEFAULT_PLAN_NAME : rest; // i18n-exception: 按文件名里的中文字样认
}

/** 计划名 → id：取英文与数字，小写、其余换成 -；一个都没有用 plan；撞了加 -2、-3… */
export function planIdFor(name: string, taken: ReadonlySet<string>): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '') || 'plan';
  for (let n = 1; ; n++) {
    const id = n === 1 ? slug : `${slug}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** 这页正文里有没有学习计划的总览 / 单元列表模块（引用 @/components/plan 的 PlanOverview 或 PlanUnits） */
export function hasPlanGuideModule(markdown: string): boolean {
  return findModuleFences(markdown).some(fence => {
    const code = parseIndentedModuleFence(fence.raw)?.attrs.code;
    return typeof code === 'string' && code.includes(PLAN_COMPONENTS_IMPORT) && /\b(PlanOverview|PlanUnits)\b/.test(code);
  });
}

/**
 * 计划原来所在的那一层（相对主题）：有学习指南就是指南所在的文件夹；没有就取各单元页「单元文件夹的上一层」的公共前缀。
 * 计划文件夹建在这一层里，只挪这一层下的指南与单元文件夹——不会把这一层本身（连同用户别的笔记）整个挪走。
 */
export function planHome(topic: string, guide: string | null, pages: readonly string[]): string {
  if (guide) return dirOf(guide.slice(topic.length + 1));
  const parents = pages.map(page => {
    const dir = dirOf(cleanPage(page));
    return dir ? dirOf(dir) : '';
  });
  if (parents.length === 0) return '';
  let common = parents[0].split('/').filter(Boolean);
  for (const parent of parents.slice(1)) {
    const segs = parent.split('/').filter(Boolean);
    let i = 0;
    while (i < common.length && i < segs.length && common[i] === segs[i]) i++;
    common = common.slice(0, i);
  }
  return common.join('/');
}

/** 相对主题的单元页 → 相对 home；不在 home 下的返回 null */
function relToHome(page: string, home: string): string | null {
  const clean = cleanPage(page);
  if (!home) return clean;
  return clean.startsWith(`${home}/`) ? clean.slice(home.length + 1) : null;
}

function unitsOf(plan: DataValue): DataValue[] {
  return Array.isArray(plan.units) ? plan.units.filter((u): u is DataValue => !!u && typeof u === 'object' && !Array.isArray(u)) : [];
}

/** 单元页（相对 home）的顶层那一项：有子路径就是顶层文件夹，没有就是页本身 */
function topEntryOf(page: string): { name: string; folder: boolean } | null {
  const segs = cleanPage(page).split('/').filter(Boolean);
  if (segs.length === 0) return null;
  return segs.length > 1 ? { name: segs[0], folder: true } : { name: mdRel(segs[0]), folder: false };
}

/** home（相对主题）里没被占用的文件夹名：名字、名字 2、名字 3…（不分大小写） */
function freeFolderName(p: Planner, topic: string, home: string, name: string): string {
  const base = home ? `${topic}/${home}` : topic;
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name} ${n}`;
    if (!p.exists(`${base}/${candidate}`)) return candidate;
  }
}

const dataText = (value: DataValue) => `${JSON.stringify(value, null, 2)}\n`;

/** 读一份主题共享数据：不存在 null；坏了（不是 JSON 对象）抛错 */
async function readData(p: Planner, topic: string, name: string): Promise<DataValue | null> {
  const rel = topicDataRel(topic, name);
  if (!rel) throw new Error(`${topic}/${name} 不是共享数据的位置`);
  const text = await p.read(rel);
  if (text === null || !text.trim()) return null;
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${rel} 不是 JSON 对象`);
  return value as DataValue;
}

/** 写一份主题共享数据（app 改写：数据文件没有指纹行） */
async function writeData(p: Planner, topic: string, name: string, value: DataValue): Promise<void> {
  await p.write(topicDataRel(topic, name)!, dataText(value), 'app');
}

/** 主题里的学习指南：主题下正文里有总览 / 单元列表模块的第一页（浅的优先，同层按名字） */
async function findGuide(p: Planner, topic: string): Promise<string | null> {
  const prefix = `${topic}/`;
  const pages = p.ctx.tree
    .filter(entry => !entry.isDir && entry.relPath.startsWith(prefix) && /\.md$/i.test(entry.relPath))
    .map(entry => entry.relPath)
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  for (const rel of pages) {
    const text = await p.read(rel);
    if (text !== null && hasPlanGuideModule(text)) return rel;
  }
  return null;
}

// ── 迁一个主题 ─────────────────────────────────────────────────────────────

export interface PlanMigrationResult {
  topic: string;
  /** 计划文件夹，相对主题目录 */
  folder: string;
  id: string;
}

/** 在一条写入事务里规划一个主题的老计划迁移；没有老计划返回 null。bakRels = 老数据改名去的位置（调用方按盘上空着的挑好） */
export async function planLegacyPlanMigration(
  p: Planner,
  topic: string,
  bakRels: { plan: string; progress: string },
): Promise<PlanMigrationResult | null> {
  const legacyPlanRel = topicDataRel(topic, LEGACY_PLAN_DATA);
  const legacyProgressRel = topicDataRel(topic, LEGACY_PROGRESS_DATA);
  if (!legacyPlanRel || !legacyProgressRel) return null;
  const legacyPlan = await readData(p, topic, LEGACY_PLAN_DATA);
  if (!legacyPlan) return null;
  const legacyProgress = await readData(p, topic, LEGACY_PROGRESS_DATA);
  const registry = (await readData(p, topic, PLAN_REGISTRY_DATA)) ?? {};
  const plans = parsePlanRegistry(registry);

  // 计划文件夹与 id
  const guide = await findGuide(p, topic);
  let entry: PlanEntry | null = plans.find(plan => plan.migrating) ?? null;
  if (!entry) {
    const legacyPages = unitsOf(legacyPlan).flatMap(unit => (typeof unit.page === 'string' && cleanPage(unit.page) ? [unit.page] : []));
    const home = planHome(topic, guide, legacyPages);
    const name = freeFolderName(p, topic, home, planNameFromGuide(guide ? baseName(guide).replace(/\.md$/i, '') : null));
    const taken = new Set(plans.map(plan => plan.id));
    let id = planIdFor(name, taken);
    // 登记表外还留着同名数据（删掉的计划）：也算占用
    for (;;) {
      const names = planDataNames(id);
      const used = (await p.read(topicDataRel(topic, names.plan)!)) !== null || (await p.read(topicDataRel(topic, names.progress)!)) !== null;
      if (!used) break;
      taken.add(id);
      id = planIdFor(name, taken);
    }
    entry = { id, folder: home ? `${home}/${name}` : name };
  }
  const folderRel = `${topic}/${entry.folder}`;
  const home = dirOf(entry.folder);
  const homeRel = home ? `${topic}/${home}` : topic;
  if (!p.exists(folderRel)) p.mkdir(folderRel, true);

  // 新数据里的 page 改成相对计划文件夹（单元文件夹整个挪进去，相对路径不变）
  const plan: DataValue = {
    ...legacyPlan,
    ...(Array.isArray(legacyPlan.units)
      ? {
          units: legacyPlan.units.map(unit => (unit && typeof unit === 'object' && !Array.isArray(unit) && typeof (unit as { page?: unknown }).page === 'string'
            ? { ...unit, page: relToHome((unit as { page: string }).page, home) ?? cleanPage((unit as { page: string }).page) }
            : unit)),
        }
      : {}),
  };

  // 学习指南与各单元的顶层项挪进计划文件夹
  const byLower = new Map(p.ctx.tree.map(item => [item.relPath.toLowerCase(), item] as const));
  const moves: FileEntry[] = [];
  const seen = new Set<string>([folderRel.toLowerCase()]);
  const add = (rel: string, folder: boolean) => {
    const item: PlanTreeEntry | undefined = byLower.get(rel.toLowerCase());
    if (!item || item.isDir !== folder || seen.has(item.relPath.toLowerCase())) return;
    // 绝不挪计划文件夹的上层（那会把用户别的笔记一起带走）
    if (folderRel.toLowerCase().startsWith(`${item.relPath.toLowerCase()}/`)) return;
    seen.add(item.relPath.toLowerCase());
    moves.push({ kind: folder ? 'folder' : 'page', rel: item.relPath });
  };
  if (guide) add(guide, false);
  for (const unit of unitsOf(plan)) {
    const top = typeof unit.page === 'string' ? topEntryOf(unit.page) : null;
    if (top) add(`${homeRel}/${top.name}`, top.folder);
  }
  if (moves.length > 0) {
    const results = await planMoveEntries(p, moves, folderRel);
    const failed = results.filter(result => result.status === 'failed');
    if (failed.length > 0) throw new Error(`${topic}: ${failed.map(result => `${result.rel}: ${result.reason ?? ''}`).join('; ')}`);
    // 撞名被改了名的顶层项：page 跟着改（不分大小写按原名对）
    const renamed = new Map<string, string>();
    for (const result of results) {
      if (result.status === 'moved' && result.to && baseName(result.to) !== baseName(result.rel)) {
        renamed.set(baseName(result.rel).toLowerCase(), baseName(result.to));
      }
    }
    if (renamed.size > 0 && Array.isArray(plan.units)) {
      plan.units = plan.units.map(unit => {
        if (!unit || typeof unit !== 'object' || Array.isArray(unit) || typeof (unit as DataValue).page !== 'string') return unit;
        const segs = cleanPage((unit as { page: string }).page).split('/');
        const key = (segs.length > 1 ? segs[0] : mdRel(segs[0])).toLowerCase();
        const to = renamed.get(key);
        if (!to) return unit;
        return { ...unit, page: segs.length > 1 ? [to, ...segs.slice(1)].join('/') : to };
      });
    }
  }

  // 新数据：已经写过的不覆盖（界面版迁到一半时用户可能已经在挪好的页上操作过）
  const names = planDataNames(entry.id);
  if ((await readData(p, topic, names.plan)) === null) await writeData(p, topic, names.plan, plan);
  if (legacyProgress && (await readData(p, topic, names.progress)) === null) await writeData(p, topic, names.progress, legacyProgress);
  const done = entry;
  await writeData(p, topic, PLAN_REGISTRY_DATA, {
    ...registry,
    plans: [...plans.filter(item => item.id !== done.id), { id: done.id, folder: done.folder }],
  });

  // 老数据改名 .bak
  p.move(legacyPlanRel, bakRels.plan);
  if ((await p.read(legacyProgressRel)) !== null) p.move(legacyProgressRel, bakRels.progress);
  return { topic, folder: entry.folder, id: entry.id };
}

/**
 * 计划文件夹改名、挪动后对回登记表：登记的文件夹不在了，就在主题里找装着这份计划单元页的文件夹，恰好一个就改登记。
 * 返回改了的计划数。正迁着的（migrating）不管。
 */
export async function planReconcileFolders(p: Planner, topic: string): Promise<number> {
  const registry = await readData(p, topic, PLAN_REGISTRY_DATA).catch(() => null);
  const plans = parsePlanRegistry(registry);
  if (!registry || plans.length === 0) return 0;
  const prefix = `${topic}/`;
  const tree = p.ctx.tree;
  const dirs = tree.filter(entry => entry.isDir && entry.relPath.startsWith(prefix)).map(entry => entry.relPath.slice(prefix.length));
  const dirSet = new Set(dirs.map(dir => dir.toLowerCase()));
  const files = new Set(tree.filter(entry => !entry.isDir).map(entry => entry.relPath.toLowerCase()));
  const registered = new Set(plans.map(plan => plan.folder.toLowerCase()));
  const moved = new Map<string, string>();
  for (const plan of plans) {
    if (plan.migrating || dirSet.has(plan.folder.toLowerCase())) continue;
    const data = await readData(p, topic, planDataNames(plan.id).plan).catch(() => null);
    const pages = unitsOf(data ?? {}).flatMap(unit => (typeof unit.page === 'string' && cleanPage(unit.page) ? [mdRel(cleanPage(unit.page))] : []));
    if (pages.length === 0) continue;
    const candidates = dirs.filter(dir => !registered.has(dir.toLowerCase())
      && pages.some(page => files.has(`${prefix}${dir}/${page}`.toLowerCase())));
    if (candidates.length === 1) moved.set(plan.id, candidates[0]);
  }
  if (moved.size === 0) return 0;
  await writeData(p, topic, PLAN_REGISTRY_DATA, {
    ...registry,
    plans: (Array.isArray(registry.plans) ? registry.plans : []).map(item => {
      const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
      return typeof id === 'string' && moved.has(id) ? { ...(item as DataValue), folder: moved.get(id)! } : item;
    }),
  });
  return moved.size;
}

// ── 迁移 ───────────────────────────────────────────────────────────────────

/** 老数据挪去的 .bak 位置：已有就 .bak2、.bak3… */
async function freeBakRel(ctx: MigrationContext, rel: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = `${rel}.bak${n === 1 ? '' : n}`;
    const [stat] = await ctx.stat([candidate]);
    if (!stat || stat.kind === null) return candidate;
  }
}

/** 主题目录：根下一级、不是隐藏的文件夹（topicDataRel 认得的才算） */
function topicsOf(tree: ReadonlyArray<{ relPath: string; isDir: boolean }>): string[] {
  return tree.filter(entry => entry.isDir && !entry.relPath.includes('/') && topicDataRel(entry.relPath, PLAN_REGISTRY_DATA)).map(entry => entry.relPath);
}

export const learningPlansMigration: ContentMigration = {
  version: 4,
  id: 'learning-plan-folders',
  commitMessage: PLAN_MIGRATION_COMMIT,
  watch: {
    matches: rel => {
      const segs = rel.split('/');
      return segs.length === 3 && segs[1] === '.data' && /^(plan|plans)\.json$/i.test(segs[2]);
    },
    onMoves: true,
  },
  async run(ctx) {
    const topics = topicsOf(await ctx.tree());
    if (topics.length === 0) return;
    const rels = topics.flatMap(topic => [topicDataRel(topic, LEGACY_PLAN_DATA)!, topicDataRel(topic, PLAN_REGISTRY_DATA)!]);
    const stats = await ctx.stat(rels);
    const has = (i: number) => stats[i]?.kind === 'file';
    // 每个主题一条事务：一个主题失败不影响别的（老数据留着，页面照旧读老数据，下次再迁）
    for (const [i, topic] of topics.entries()) {
      if (!has(i * 2) || ctx.skip(topic)) continue;
      try {
        const bak = {
          plan: await freeBakRel(ctx, topicDataRel(topic, LEGACY_PLAN_DATA)!),
          progress: await freeBakRel(ctx, topicDataRel(topic, LEGACY_PROGRESS_DATA)!),
        };
        await ctx.plan(PLAN_MIGRATION_COMMIT, p => planLegacyPlanMigration(p, topic, bak));
      } catch (e) {
        ctx.fail(topic, e);
      }
    }
    // 对回登记表：失败不拦版本（下次挪动 / 启动再对）
    for (const [i, topic] of topics.entries()) {
      if (!has(i * 2 + 1) && !has(i * 2)) continue;
      await ctx.plan(RECONCILE_COMMIT, p => planReconcileFolders(p, topic), { snapshot: false }).catch(() => 0);
    }
  },
};
