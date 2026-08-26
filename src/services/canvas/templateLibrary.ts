/**
 * canvas/templateLibrary.ts — 画布模板库（canvas_templates / v85）读写。
 *
 * 与组件库（componentLibrary.ts）同一套口径：库是全局的，不分 scope；入库前先过
 * evaluateTemplate——库里只允许存「求值得通、契约齐全」的模板，坏代码在门口就被挡下，
 * 插到画布那一刻不必再防一遍。
 *
 * 插到画布上的区域存的是 source 快照，与库记录没有引用关系：这里改了删了都影响不到它。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry } from './dbUtil';
import { evaluateTemplate, type SlotModel } from './templateEngine';

/** 库里的一个模板。函数没法落库，用时拿 source 现求值。 */
export interface CanvasTemplate {
  id: string;
  name: string;
  slotModel: SlotModel;
  /** 用户粘贴的代码原文 */
  source: string;
  /** 发布次数：同 id 每发布一版 +1（v96）。旧版本由已插入区域的 source 快照持有。 */
  version: number;
  origin: 'builtin' | 'user';
  createdAt: number;
}

interface TemplateRow {
  id: string; name: string; slot_model: string; source: string; created_at: number;
  version: number; origin: string;
}

const toTemplate = (r: TemplateRow): CanvasTemplate => ({
  id: r.id,
  name: r.name,
  slotModel: r.slot_model as SlotModel,
  source: r.source,
  version: Number(r.version) || 1,
  origin: r.origin === 'builtin' ? 'builtin' : 'user',
  createdAt: r.created_at,
});

/** 取全部在册模板（created_at 升序 = 先入库的排前面）。软删掉的不在其中。非 Tauri → 空。 */
export async function listTemplates(): Promise<CanvasTemplate[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<TemplateRow[]>(
    "SELECT * FROM canvas_templates WHERE status = 'published' ORDER BY created_at",
  );
  return rows.map(toTemplate);
}

/**
 * 粘贴的原文 → 入库。求值失败**抛错**：到了这一步已经是用户按下「入库」的确定动作，
 * 失败必须打断流程，不能悄悄存个跑不起来的模板。
 * 非 Tauri 环境不落库，但仍返回同形状的内存对象供调用方走完流程（同 addComponent 口径）。
 */
export async function addTemplate(source: string): Promise<CanvasTemplate> {
  const { manifest } = evaluateTemplate(source);

  const tpl: CanvasTemplate = {
    id: crypto.randomUUID(),
    name: manifest.name,
    slotModel: manifest.slotModel,
    source,
    version: 1,
    origin: 'user',
    createdAt: Date.now(),
  };
  if (!isTauri()) return tpl;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT INTO canvas_templates (id, name, slot_model, source, created_at, version, origin)
     VALUES (?, ?, ?, ?, ?, 1, 'user')`,
    [tpl.id, tpl.name, tpl.slotModel, tpl.source, tpl.createdAt],
  );
  return tpl;
}

/**
 * 删一个模板：置 status='retired'，行留着（v97）。画布上已插入的区域是快照，不受影响。
 * 删除只是「以后别再选它了」，「我的资产」面板里还能把它恢复回来。
 */
export async function deleteTemplate(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, "UPDATE canvas_templates SET status = 'retired' WHERE id = ?", [id]);
}

/** 撤销删除：把软删掉的那一行放回在册。 */
export async function restoreTemplate(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, "UPDATE canvas_templates SET status = 'published' WHERE id = ?", [id]);
}
