/**
 * canvas/componentLibrary.ts — 画布组件库（canvas_components / v84）读写。
 *
 * 库是全局的，不分 scope：组件是资产，跟字体一个性质，攒下来到处都能用（见 v84 注释）。
 * 入库前先过 parseComponent——库里只允许存「解析得通」的组件，坏代码在门口就被挡下，
 * 免得渲染侧每次插入都得再防一遍。
 *
 * 与卡片内已插入的组件方块没有引用关系：方块是插入那一刻的快照（body/fields 进 TipTap
 * attrs），这里改了删了都影响不到它——这是产品拍板的口径，不是实现凑合。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry } from './dbUtil';
import {
  hasDynamicImport, normalizeFields, parseComponent, type ComponentField, type ComponentManifest,
} from './componentManifest';

/** 库里的一个组件。fields 已是规范化后的数组（坏项在入库/读取两侧都被滤掉）。 */
export interface CanvasComponent {
  id: string;
  name: string;
  height: number;
  fields: ComponentField[];
  /** AI 说明书保留在 source 中，读取时重新解析，不修改旧表结构。 */
  manifest?: ComponentManifest | null;
  /** 说明书头之后的组件体（自包含 HTML+CSS+JS） */
  body: string;
  /** 用户粘贴的原文（含说明书头），改组件时原样回填 */
  source: string;
  /** 发布次数：同 id 每发布一版 +1（v96）。旧版本由已插入方块的快照持有，库里不留行。 */
  version: number;
  origin: 'builtin' | 'user';
  createdAt: number;
}

interface ComponentRow {
  id: string; name: string; height: number;
  fields_json: string; body: string; source: string; created_at: number;
  version: number; origin: string;
}

const toComponent = (r: ComponentRow): CanvasComponent => ({
  id: r.id,
  name: r.name,
  height: r.height,
  // 脏值当没声明字段（同 mappers 的容错纪律）：一个坏 JSON 不该让整个库读不出来
  fields: parseFieldsJson(r.fields_json),
  manifest: parseStoredManifest(r.source),
  body: r.body,
  source: r.source,
  version: Number(r.version) || 1,
  origin: r.origin === 'builtin' ? 'builtin' : 'user',
  createdAt: r.created_at,
});

function parseFieldsJson(json: string): ComponentField[] {
  try {
    return normalizeFields(JSON.parse(json));
  } catch {
    return [];
  }
}

function parseStoredManifest(source: string) {
  const parsed = parseComponent(source);
  return parsed.ok ? parsed.manifest : null;
}

/** 取全部在册组件（created_at 升序 = 先入库的排前面）。软删掉的不在其中。非 Tauri → 空。 */
export async function listComponents(): Promise<CanvasComponent[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<ComponentRow[]>(
    "SELECT * FROM canvas_components WHERE status = 'published' ORDER BY created_at",
  );
  return rows.map(toComponent);
}

/**
 * 粘贴的原文 → 入库。解析失败**抛错**（与 parseComponent 返回结果对象相反）：
 * 到了这一步已经是用户按下「入库」的确定动作，失败必须打断流程，不能悄悄存个半成品。
 * 非 Tauri 环境不落库，但仍返回同形状的内存对象供调用方走完流程（同 createCardDoc 口径）。
 */
export async function addComponent(source: string): Promise<CanvasComponent> {
  const parsed = parseComponent(source);
  if (!parsed.ok) throw new Error(parsed.error);
  // 沙箱的 CSP 已经拦了远程加载，这里再挡一道源码：动态 import 是 CSP 之外的最后一个网络口子
  if (hasDynamicImport(parsed.body)) throw new Error('组件代码不允许动态加载外部模块（import() / importScripts）');

  const comp: CanvasComponent = {
    id: crypto.randomUUID(),
    name: parsed.manifest.name,
    height: parsed.manifest.height,
    fields: parsed.manifest.fields,
    manifest: parsed.manifest,
    body: parsed.body,
    source,
    version: 1,
    origin: 'user',
    createdAt: Date.now(),
  };
  if (!isTauri()) return comp;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT INTO canvas_components
       (id, name, height, fields_json, body, source, created_at, version, origin)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'user')`,
    [comp.id, comp.name, comp.height, JSON.stringify(comp.fields), comp.body, comp.source, comp.createdAt],
  );
  return comp;
}

/**
 * 删一个组件：置 status='retired'，行留着（v97）。已插入卡片的方块是快照，不受影响。
 * 删除只是「以后别再选它了」，「我的资产」面板里还能把它恢复回来。
 */
export async function deleteComponent(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, "UPDATE canvas_components SET status = 'retired' WHERE id = ?", [id]);
}

/** 撤销删除：把软删掉的那一行放回在册。 */
export async function restoreComponent(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, "UPDATE canvas_components SET status = 'published' WHERE id = ?", [id]);
}
