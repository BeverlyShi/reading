/**
 * components — 「我的组件」的磁盘端：用户把页面上的模块存成组件，之后像盖章一样插进别的页。
 *
 * - 位置：wiki 根下的隐藏目录 `.reading/components/`（点开头的目录列树时跳过，不进页面树）。
 * - 一个组件一个文件 `<id>.md`，全文就是一段 reading-module 围栏：title = 组件名，
 *   component = {id, version, base?}。存的是「章」：保留格式、源码与 texts，不存 state / layout / width。
 * - 删除 = 挪进 `.reading/trash/components/<id>.md`，恢复再挪回来，所以删除可以撤销。
 * - 每次改动和其他 wiki 写入一样提交一次 git（尽力而为）。
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tr } from '../uiLang.js';
import { parseModuleFence, serializeModuleFence, type ModuleFenceAttrs } from '../wikiModuleFence.js';
import {
  MODULE_COMPONENT_BASE_MAX,
  MODULE_COMPONENT_ID_RE,
  MODULE_TITLE_MAX,
  isModuleComponentRef,
  moduleAttrIssue,
  unknownModuleAttrKeys,
  type ModuleComponentRef,
} from '../wikiModuleSpec.js';
import { gitCommit, safeJoin } from './index.js';

export const COMPONENTS_DIR = '.reading/components';
export const COMPONENTS_TRASH_DIR = '.reading/trash/components';

export interface StoredComponent {
  id: string;
  /** 组件名（即围栏里的 title） */
  name: string;
  version: number;
  /** 从哪个内置组件改来的（给人看的说明，如「时间线 v1」） */
  base?: string;
  /** 解析出的全部模块属性（含 code / html / format / texts / component） */
  attrs: ModuleFenceAttrs;
  mtimeMs: number;
}

export interface SaveComponentInput {
  /** 缺省 = 新建组件；给了且已存在 = 存成新版本（version + 1） */
  id?: string;
  name: string;
  base?: string;
  attrs: ModuleFenceAttrs;
}

/**
 * 组件存档里不留的属性：state 是某一页的交互状态，layout / width 是某一页的排版，
 * id 是某一处实例的编号（插进页面的每一份各起各的，权限授权按它记）；permissions 留着，它是组件能力的一部分
 */
const STAMP_DROP_KEYS = ['state', 'layout', 'width', 'component', 'id'];

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function checkId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !MODULE_COMPONENT_ID_RE.test(id)) {
    throw new Error(tr('组件 id 不合法', 'Invalid component id'));
  }
}

function newId(): string {
  return `c${Date.now().toString(36)}${randomUUID().replace(/-/g, '').slice(0, 6)}`;
}

/** 建隐藏目录（幂等）；落点是否越界交给随后的 safeJoin 判 */
async function ensureDir(root: string, rel: string): Promise<void> {
  try {
    await fs.mkdir(path.join(await fs.realpath(root), rel), { recursive: true });
  } catch (e) {
    throw new Error(tr(`创建 ${rel} 失败: ${errText(e)}`, `Failed to create ${rel}: ${errText(e)}`));
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

/** 一个组件文件 → StoredComponent；结构坏了、没有合法的 component 都返回 null */
async function readComponent(file: string, id: string): Promise<StoredComponent | null> {
  let content: string;
  let mtimeMs: number;
  try {
    content = await fs.readFile(file, 'utf8');
    mtimeMs = Math.floor((await fs.stat(file)).mtimeMs);
  } catch {
    return null;
  }
  const parsed = parseModuleFence(content.replace(/\s+$/, ''));
  if (!parsed) return null;
  const ref = parsed.attrs.component;
  if (!isModuleComponentRef(ref)) return null;
  const name = typeof parsed.attrs.title === 'string' && parsed.attrs.title ? parsed.attrs.title : id;
  return {
    id,
    name,
    version: ref.version,
    ...(ref.base !== undefined ? { base: ref.base } : {}),
    attrs: parsed.attrs,
    mtimeMs,
  };
}

/** 全部组件，按文件修改时间新的在前；读不懂的文件跳过 */
export async function listComponents(root: string): Promise<StoredComponent[]> {
  let names: string[];
  try {
    names = await fs.readdir(path.join(await fs.realpath(root), COMPONENTS_DIR));
  } catch {
    return [];
  }
  const out: StoredComponent[] = [];
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.md')) continue;
    const id = name.slice(0, -3);
    if (!MODULE_COMPONENT_ID_RE.test(id)) continue;
    let file: string;
    try {
      file = await safeJoin(root, `${COMPONENTS_DIR}/${name}`, true);
    } catch {
      continue;
    }
    const item = await readComponent(file, id);
    if (item) out.push(item);
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** 存组件：新 id 从 1 版起；已有的 id 版本 + 1（base 没给就沿用旧的） */
export async function saveComponent(root: string, input: SaveComponentInput): Promise<StoredComponent> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > MODULE_TITLE_MAX) {
    throw new Error(tr(`组件名不能为空，最多 ${MODULE_TITLE_MAX} 个字`, `Component name must be 1–${MODULE_TITLE_MAX} characters`));
  }
  if (input.base !== undefined && (typeof input.base !== 'string' || input.base.length > MODULE_COMPONENT_BASE_MAX)) {
    throw new Error(tr('组件来源说明不合法', 'Invalid component base'));
  }
  const id = input.id ?? newId();
  checkId(id);
  await ensureDir(root, COMPONENTS_DIR);
  const file = await safeJoin(root, `${COMPONENTS_DIR}/${id}.md`, true);
  const previous = input.id !== undefined && (await exists(file)) ? await readComponent(file, id) : null;
  const base = input.base ?? previous?.base;
  const component: ModuleComponentRef = { id, version: (previous?.version ?? 0) + 1, ...(base ? { base } : {}) };

  const attrs: ModuleFenceAttrs = {};
  for (const [key, value] of Object.entries(input.attrs ?? {})) {
    if (!STAMP_DROP_KEYS.includes(key)) attrs[key] = value;
  }
  attrs.version = attrs.version ?? 1;
  attrs.title = name;
  attrs.component = component;
  const unknown = unknownModuleAttrKeys(attrs);
  if (unknown.length > 0) {
    throw new Error(tr(`模块属性里有认不得的字段：${unknown.join('、')}`, `Unknown module fields: ${unknown.join(', ')}`));
  }
  const field = moduleAttrIssue(attrs);
  if (field) throw new Error(tr(`模块属性 ${field} 不合法`, `Invalid module field: ${field}`));

  try {
    await fs.writeFile(file, `${serializeModuleFence(attrs)}\n`);
  } catch (e) {
    throw new Error(tr(`保存组件失败: ${errText(e)}`, `Failed to save component: ${errText(e)}`));
  }
  await gitCommit(await fs.realpath(root), `wiki: 组件 ${name}`); // i18n-exception: git 提交信息
  const saved = await readComponent(file, id);
  if (!saved) throw new Error(tr('保存组件失败', 'Failed to save component'));
  return saved;
}

/** from 目录里的 <id>.md 挪到 to 目录；目标已存在时覆盖（回收站里同 id 的旧档让位） */
async function moveComponent(root: string, id: unknown, fromDir: string, toDir: string, verb: string): Promise<void> {
  checkId(id);
  const from = await safeJoin(root, `${fromDir}/${id}.md`, true).catch(() => null);
  if (!from || !(await exists(from))) throw new Error(tr(`组件 ${id} 不存在`, `Component ${id} doesn't exist`));
  const name = (await readComponent(from, id))?.name ?? id;
  await ensureDir(root, toDir);
  const to = await safeJoin(root, `${toDir}/${id}.md`, true);
  try {
    await fs.rename(from, to);
  } catch (e) {
    throw new Error(tr(`移动组件失败: ${errText(e)}`, `Failed to move component: ${errText(e)}`));
  }
  await gitCommit(await fs.realpath(root), `wiki: ${verb}组件 ${name}`); // i18n-exception: git 提交信息
}

/** 删除：挪进回收站，可用 restoreComponent 撤销 */
export async function deleteComponent(root: string, id: string): Promise<void> {
  await moveComponent(root, id, COMPONENTS_DIR, COMPONENTS_TRASH_DIR, '删除'); // i18n-exception: git 提交信息
}

/** 从回收站挪回来；组件目录里已有同 id 的（删后又存过）不覆盖，报错 */
export async function restoreComponent(root: string, id: string): Promise<void> {
  checkId(id);
  await ensureDir(root, COMPONENTS_DIR);
  const target = await safeJoin(root, `${COMPONENTS_DIR}/${id}.md`, true);
  if (await exists(target)) throw new Error(tr(`组件 ${id} 已存在`, `Component ${id} already exists`));
  await moveComponent(root, id, COMPONENTS_TRASH_DIR, COMPONENTS_DIR, '恢复'); // i18n-exception: git 提交信息
}
