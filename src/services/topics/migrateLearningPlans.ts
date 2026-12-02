/**
 * migrateLearningPlans — 学习计划装进计划文件夹（老结构迁新结构），以及计划文件夹改名、挪动后对回登记表。
 *
 * 老结构：计划直接建在主题根——学习指南 `<主题>/xx 学习指南.md`、单元 `<主题>/01 xx/01 xx.md`，
 * 数据 `<主题>/.data/plan.json`、`progress.json`。
 * 新结构：`<主题>/<计划名>/` 里放学习指南与单元文件夹；数据 `plan-<id>`、`progress-<id>`（仍在主题的 .data 下），
 * 登记表 `plans` 记 id → 计划文件夹（形状与找计划的规则见 core 的 wikiModuleSpec）。
 *
 * 迁一个主题（migrateLegacyPlan），步骤：
 *   1. 读老的 plan / progress：没有 plan 什么都不做；坏了直接报错，什么都不动。
 *   2. 定计划文件夹：登记表里有带 migrating 的一条（上次迁到一半）就接着用它；否则找学习指南（主题根里引用了
 *      PlanOverview / PlanUnits 的那页），文件名去掉末尾「指南」是计划名（剩下空的或只剩「学习」叫「学习计划」），
 *      重名加「 2」；id 取计划名里的英文与数字，撞了加 -2。建文件夹。
 *   3. 写新数据并读回核对：page 原样（单元文件夹整个挪进计划文件夹，相对计划文件夹的路径就是原来相对主题的路径），进度原样。
 *   4. 登记，带 migrating。
 *   5. 学习指南、各单元页的顶层文件夹（单元页直接在主题根的就是页本身）走 moveEntries 挪进计划文件夹，正文里写死路径的链接跟着改。
 *      学习指南不改名：按标题的 [[链接]] 照样有效，也不会和别的计划的「学习指南」同名。撞名被改了名的，page 跟着改。
 *   6. 老数据改名成 `.bak`（不删：留一份原样的，出了岔子还找得回；改名后不再是共享数据，也不会再触发迁移）。
 *   7. 去掉 migrating。
 * 中途失败不丢数据：老数据到第 6 步才挪开，在那之前没挪的页照旧读老数据；下次再迁认出 migrating 那条，接着用同一个文件夹。
 * 全 app 一次只迁一个主题（排队）；排到时老数据已经不在就什么都不做，不会迁两次。
 *
 * 对回登记表（reconcilePlanFolders）：登记的计划文件夹在盘上找不到了（左栏改了名、挪了地方），就在主题里找装着这份计划
 * 单元页的文件夹（`<文件夹>/<单元 page>` 存在），恰好一个就改登记。
 */

import { findModuleFences, parseIndentedModuleFence } from '@reading/core/wikiModuleFence';
import {
  LEGACY_PLAN_DATA,
  LEGACY_PROGRESS_DATA,
  PLAN_COMPONENTS_IMPORT,
  PLAN_REGISTRY_DATA,
  parsePlanRegistry,
  planDataNames,
  topicDataRel,
  type PlanEntry,
} from '@reading/core/wikiModuleSpec';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { commitWiki, moveEntry, readFile, statPaths, type WikiEntry } from '@/services/wiki/wikiService';
import {
  noteTopicDataGone, readTopicData, updateTopicData, writeTopicData, type TopicDataValue,
} from '@/services/wiki/topicData';
import { makeFolder, moveEntries, type FileEntry } from './topicFileOps';

/** 迁移那一次提交的说明：写进用户 wiki 的 git 历史 */
const COMMIT_MESSAGE = 'wiki: 学习计划装进计划文件夹（迁移）'; // i18n-exception: git 提交信息是数据不是界面
/** 找不到学习指南、或指南名去掉「指南」后没剩下什么时的计划名 */
const DEFAULT_PLAN_NAME = '学习计划'; // i18n-exception: 落盘的文件夹名，方案定的就是这个名字

export interface PlanMigrationResult {
  topic: string;
  /** 计划文件夹，相对主题目录 */
  folder: string;
  id: string;
}

export interface PlanMigrationContext {
  /** 文件树（listTree 全量） */
  tree: readonly WikiEntry[];
  index: WikiIndex;
}

const baseName = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1);
const mdRel = (rel: string) => (/\.md$/i.test(rel) ? rel : `${rel}.md`);
const cleanPage = (page: string) => page.trim().replace(/^\/+/, '');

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

async function exists(root: string, rels: string[]): Promise<boolean[]> {
  const stats = await statPaths(root, rels);
  return rels.map((_rel, i) => stats[i]?.kind === 'file');
}

/** 主题根里的学习指南：直接在主题根、正文里有总览 / 单元列表模块的第一页（按名字排） */
async function findGuide(root: string, topic: string, tree: readonly WikiEntry[]): Promise<string | null> {
  const prefix = `${topic}/`;
  const pages = tree
    .filter(entry => !entry.isDir && entry.relPath.startsWith(prefix) && /\.md$/i.test(entry.relPath))
    .map(entry => entry.relPath)
    // 学习指南可能不在主题根（比如主题「学习」下的「agent学习/xx 学习指南.md」）：浅的优先，同层按名字
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  for (const rel of pages) {
    try {
      if (hasPlanGuideModule(await readFile(root, rel))) return rel;
    } catch (e) {
      console.warn('[planMigration] failed to read page, skipped:', rel, e);
    }
  }
  return null;
}

/** home（相对主题，'' 是主题根）里没被占用的文件夹名：名字、名字 2、名字 3…（不分大小写） */
function freeFolderName(topic: string, home: string, name: string, tree: readonly WikiEntry[]): string {
  const taken = new Set(tree.map(entry => entry.relPath.toLowerCase()));
  const base = home ? `${topic}/${home}` : topic;
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name} ${n}`;
    if (!taken.has(`${base}/${candidate}`.toLowerCase())) return candidate;
  }
}

const dirOf = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');

/**
 * 计划原来所在的那一层（相对主题）：有学习指南就是指南所在的文件夹；没有就取各单元页「单元文件夹的上一层」的公共前缀。
 * 计划文件夹建在这一层里，只挪这一层下的指南与单元文件夹——不会把这一层本身（连同用户别的笔记）整个挪走。
 */
export function planHome(topic: string, guide: string | null, pages: readonly string[]): string {
  if (guide) return dirOf(guide.slice(topic.length + 1));
  const parents = pages.map(page => {
    const dir = dirOf(cleanPage(page));
    return dir.includes('/') || dir ? dirOf(dir) : '';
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

/** 老数据挪去的 .bak 位置：已有就 .bak2、.bak3… */
async function freeBakRel(root: string, rel: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = `${rel}.bak${n === 1 ? '' : n}`;
    const [stat] = await statPaths(root, [candidate]);
    if (!stat || stat.kind === null) return candidate;
  }
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 写一份数据再读回来核对；对不上报错 */
async function writeChecked(root: string, topic: string, name: string, value: TopicDataValue): Promise<void> {
  await writeTopicData(root, topic, name, value);
  if (!sameJson(await readTopicData(root, topic, name), value)) throw new Error(`[planMigration] ${topic}/${name} didn't read back the same`);
}

function setRegistry(root: string, topic: string, edit: (plans: PlanEntry[]) => PlanEntry[]): Promise<TopicDataValue> {
  return updateTopicData(root, topic, PLAN_REGISTRY_DATA, current => ({ ...(current ?? {}), plans: edit(parsePlanRegistry(current)) }));
}

function unitsOf(plan: TopicDataValue): Array<Record<string, unknown>> {
  return Array.isArray(plan.units) ? plan.units.filter((u): u is Record<string, unknown> => !!u && typeof u === 'object' && !Array.isArray(u)) : [];
}

/** 单元页（相对主题）在主题根的顶层那一项：有子路径就是顶层文件夹，没有就是页本身 */
function topEntryOf(page: string): { name: string; folder: boolean } | null {
  const segs = cleanPage(page).split('/').filter(Boolean);
  if (segs.length === 0) return null;
  return segs.length > 1 ? { name: segs[0], folder: true } : { name: mdRel(segs[0]), folder: false };
}

let queue: Promise<unknown> = Promise.resolve();

/** 迁一个主题的老计划。没有老计划返回 null；失败抛错（已经做了的不回滚，老数据还在，下次接着迁） */
export function migrateLegacyPlan(root: string, topic: string, ctx: PlanMigrationContext): Promise<PlanMigrationResult | null> {
  const run = queue.then(() => migrateOne(root, topic, ctx));
  queue = run.catch(() => {});
  return run;
}

async function migrateOne(root: string, topic: string, ctx: PlanMigrationContext): Promise<PlanMigrationResult | null> {
  const legacyPlanRel = topicDataRel(topic, LEGACY_PLAN_DATA);
  const legacyProgressRel = topicDataRel(topic, LEGACY_PROGRESS_DATA);
  if (!legacyPlanRel || !legacyProgressRel) return null;
  const [hasPlan] = await exists(root, [legacyPlanRel]);
  if (!hasPlan) return null;

  // 1. 老数据（坏了 readTopicData 直接抛错，什么都没动）
  const legacyPlan = await readTopicData(root, topic, LEGACY_PLAN_DATA);
  if (!legacyPlan) return null;
  const legacyProgress = await readTopicData(root, topic, LEGACY_PROGRESS_DATA);
  const plans = parsePlanRegistry(await readTopicData(root, topic, PLAN_REGISTRY_DATA));
  const tree = ctx.tree;
  const known = new Set(tree.map(entry => entry.relPath.toLowerCase()));

  // 2. 计划文件夹与 id
  const guide = await findGuide(root, topic, tree);
  let entry = plans.find(plan => plan.migrating) ?? null;
  if (!entry) {
    const legacyPages = unitsOf(legacyPlan).flatMap(unit => (typeof unit.page === 'string' && cleanPage(unit.page) ? [unit.page] : []));
    const home = planHome(topic, guide, legacyPages);
    const name = freeFolderName(topic, home, planNameFromGuide(guide ? baseName(guide).replace(/\.md$/i, '') : null), tree);
    const folder = home ? `${home}/${name}` : name;
    const taken = new Set(plans.map(plan => plan.id));
    let id = planIdFor(name, taken);
    // 登记表外还留着同名数据（删掉的计划）：也算占用
    while (true) {
      const names = planDataNames(id);
      const used = await exists(root, [topicDataRel(topic, names.plan)!, topicDataRel(topic, names.progress)!]);
      if (!used.some(Boolean)) break;
      taken.add(id);
      id = planIdFor(name, taken);
    }
    entry = { id, folder, migrating: true };
  }
  const folderRel = `${topic}/${entry.folder}`;
  const home = dirOf(entry.folder);
  const homeRel = home ? `${topic}/${home}` : topic;
  if (!known.has(folderRel.toLowerCase())) {
    const at = folderRel.lastIndexOf('/');
    await makeFolder(root, folderRel.slice(0, at), folderRel.slice(at + 1), { exact: true }, { tree });
  }

  // 3. 新数据：接着迁的、新数据已经写过的不覆盖（期间用户可能已经在挪好的页上操作过）
  const names = planDataNames(entry.id);
  const plan: TopicDataValue = {
    ...legacyPlan,
    ...(Array.isArray(legacyPlan.units)
      ? { units: legacyPlan.units.map(unit => (unit && typeof unit === 'object' && !Array.isArray(unit) && typeof (unit as { page?: unknown }).page === 'string'
        ? { ...unit, page: relToHome((unit as { page: string }).page, home) ?? cleanPage((unit as { page: string }).page) } : unit)) }
      : {}),
  };
  const [hasNewPlan, hasNewProgress] = await exists(root, [topicDataRel(topic, names.plan)!, topicDataRel(topic, names.progress)!]);
  if (!hasNewPlan) await writeChecked(root, topic, names.plan, plan);
  if (legacyProgress && !hasNewProgress) await writeChecked(root, topic, names.progress, legacyProgress);

  // 4. 登记（带 migrating）
  const pending = entry;
  await setRegistry(root, topic, list => [...list.filter(item => item.id !== pending.id), { id: pending.id, folder: pending.folder, migrating: true }]);

  // 5. 学习指南与各单元的顶层文件夹挪进计划文件夹
  const byLower = new Map(tree.map(item => [item.relPath.toLowerCase(), item]));
  const moves: FileEntry[] = [];
  const seen = new Set<string>([folderRel.toLowerCase()]);
  const add = (rel: string, folder: boolean) => {
    const item = byLower.get(rel.toLowerCase());
    if (!item || item.isDir !== folder || seen.has(item.relPath.toLowerCase())) return;
    // 绝不挪计划文件夹的上层（那会把用户别的笔记一起带走）
    if (folderRel.toLowerCase().startsWith(`${item.relPath.toLowerCase()}/`)) return;
    seen.add(item.relPath.toLowerCase());
    moves.push({ kind: folder ? 'folder' : 'page', rel: item.relPath });
  };
  if (guide) add(guide, false);
  for (const unit of unitsOf(plan)) {
    // plan 里的 page 已经是相对 home 的；不在 home 下的单元不挪
    const top = typeof unit.page === 'string' ? topEntryOf(unit.page) : null;
    if (top) add(`${homeRel}/${top.name}`, top.folder);
  }
  if (moves.length > 0) {
    const { results } = await moveEntries(root, ctx.index, moves, folderRel, { tree });
    // 撞名被改了名的顶层项：page 跟着改（不分大小写按原名对）
    const renamed = new Map<string, string>();
    for (const result of results) {
      if (result.status === 'moved' && result.to && baseName(result.to) !== baseName(result.rel)) {
        renamed.set(baseName(result.rel).toLowerCase(), baseName(result.to));
      }
    }
    if (renamed.size > 0) {
      await updateTopicData(root, topic, names.plan, current => {
        const base = current ?? plan;
        return {
          ...base,
          units: unitsOf(base).map(unit => {
            if (typeof unit.page !== 'string') return unit;
            const segs = cleanPage(unit.page).split('/');
            const key = (segs.length > 1 ? segs[0] : mdRel(segs[0])).toLowerCase();
            const to = renamed.get(key);
            if (!to) return unit;
            return { ...unit, page: segs.length > 1 ? [to, ...segs.slice(1)].join('/') : to };
          }),
        };
      });
    }
    const failed = results.filter(result => result.status === 'failed');
    if (failed.length > 0) throw new Error(`[planMigration] ${topic}: ${failed.map(result => `${result.rel}: ${result.reason ?? ''}`).join('; ')}`);
  }

  // 6. 老数据改名 .bak（先记成「已经不在了」，监听报上来的消失不出批注卡）
  for (const [name, rel] of [[LEGACY_PLAN_DATA, legacyPlanRel], [LEGACY_PROGRESS_DATA, legacyProgressRel]] as const) {
    const [present] = await exists(root, [rel]);
    if (!present) continue;
    noteTopicDataGone(root, topic, name);
    await moveEntry(root, rel, await freeBakRel(root, rel));
  }

  // 7. 收尾
  await setRegistry(root, topic, list => list.map(item => (item.id === pending.id ? { id: item.id, folder: item.folder } : item)));
  await commitWiki(root, undefined, COMMIT_MESSAGE).catch(e => console.warn('[planMigration] commit failed:', e));
  return { topic, folder: entry.folder, id: entry.id };
}

/**
 * 计划文件夹改名、挪动后对回登记表：登记的文件夹不在了，就在主题里找装着这份计划单元页的文件夹，恰好一个就改登记。
 * 返回改了的计划数。正迁着的（migrating）不管。
 */
export async function reconcilePlanFolders(root: string, topic: string, tree: readonly WikiEntry[]): Promise<number> {
  const plans = parsePlanRegistry(await readTopicData(root, topic, PLAN_REGISTRY_DATA));
  if (plans.length === 0) return 0;
  const prefix = `${topic}/`;
  const dirs = tree.filter(entry => entry.isDir && entry.relPath.startsWith(prefix)).map(entry => entry.relPath.slice(prefix.length));
  const dirSet = new Set(dirs.map(dir => dir.toLowerCase()));
  const files = new Set(tree.filter(entry => !entry.isDir).map(entry => entry.relPath.toLowerCase()));
  const registered = new Set(plans.map(plan => plan.folder.toLowerCase()));
  const moved = new Map<string, string>();
  for (const plan of plans) {
    if (plan.migrating || dirSet.has(plan.folder.toLowerCase())) continue;
    let data: TopicDataValue | null;
    try {
      data = await readTopicData(root, topic, planDataNames(plan.id).plan);
    } catch {
      continue;
    }
    const pages = unitsOf(data ?? {}).flatMap(unit => (typeof unit.page === 'string' && cleanPage(unit.page) ? [mdRel(cleanPage(unit.page))] : []));
    if (pages.length === 0) continue;
    const candidates = dirs.filter(dir => !registered.has(dir.toLowerCase())
      && pages.some(page => files.has(`${prefix}${dir}/${page}`.toLowerCase())));
    if (candidates.length === 1) moved.set(plan.id, candidates[0]);
  }
  if (moved.size === 0) return 0;
  await setRegistry(root, topic, list => list.map(item => (moved.has(item.id) ? { ...item, folder: moved.get(item.id)! } : item)));
  return moved.size;
}
