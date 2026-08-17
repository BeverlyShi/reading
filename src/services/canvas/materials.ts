/**
 * canvas/materials.ts — 材料（canvas_materials，大纲 2.0 / v75）读写。
 *
 * 材料是「Agent 从指定问答归纳出的、支撑某个观点的内容」（PRD 5.4）：不脱离观点独立存在、
 * 不单独进待整理区，所以本层的读写口径一律以 cluster_id 为轴。
 * 表没有软删列——删除的撤销靠 ChangeSet 的删前快照（见 changeSetExecutor），本层只做硬删。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry } from './dbUtil';
import { flattenMaterialBlock } from './materialBlock';
import { toMaterial, type MaterialRow } from './mappers';
import type { CanvasMaterial, NodeOrigin, Section } from './types';

/** 观点内材料序号间隔：留空隙便于往中间插而不必重排（同 order.ts 的章 / 簇口径）。 */
export const MATERIAL_ORDER_GAP = 1000;

/** 取一个观点下的全部材料（order_index 升序，缺失回退 created_at）。 */
export async function loadMaterials(clusterId: string): Promise<CanvasMaterial[]> {
  return loadMaterialsByClusters([clusterId]);
}

/** 批量取多个观点的材料（大纲装载 / 风险重算取现状用）。 */
export async function loadMaterialsByClusters(clusterIds: string[]): Promise<CanvasMaterial[]> {
  if (!isTauri() || clusterIds.length === 0) return [];
  const db = await getDb();
  const ph = clusterIds.map(() => '?').join(',');
  const rows = await db.select<MaterialRow[]>(
    `SELECT * FROM canvas_materials WHERE cluster_id IN (${ph})
      ORDER BY order_index IS NULL, order_index, created_at`,
    clusterIds,
  );
  return rows.map(toMaterial);
}

/**
 * 写入一条材料（重复 id 覆盖写——执行器崩溃续跑会用同一个预分配 id 重放本条）。
 * 双写：积木落 block_json（事实源），content 由积木压平生成；不给积木即纯文本材料，
 * block_json 留空（语义上就是一块文本积木），下游读取方照旧只看 content。
 */
export async function insertMaterial(material: CanvasMaterial): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const block = material.block ?? null;
  await execWithRetry(
    db,
    `INSERT OR REPLACE INTO canvas_materials
       (id, cluster_id, content, block_json, role, source_message_id, origin, order_index, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [material.id, material.clusterId,
     block ? flattenMaterialBlock(block) : material.content,
     block ? JSON.stringify(block) : null,
     material.role, material.sourceMessageId, material.origin ?? 'ai',
     material.orderIndex ?? null, material.createdAt],
  );
}

/**
 * 改一条材料的内容（融合 / 改写材料的承接者落地用；用户在内容卡里改积木也走这里）。
 * 给了积木就双写（content 由它压平）；不给则整条降级为纯文本材料，block_json 一并清空——
 * 留着上一版的积木，读出来的会是与 content 不符的旧结构。
 * 给了 origin 才改来源记账（用户手改置 'user-edited'，Agent 改写不传即保持原值）。
 */
export async function updateMaterialContent(
  materialId: string, content: string, block?: Section | null, origin?: NodeOrigin,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const text = block ? flattenMaterialBlock(block) : content;
  const json = block ? JSON.stringify(block) : null;
  await execWithRetry(
    db,
    origin
      ? `UPDATE canvas_materials SET content = ?, block_json = ?, origin = ? WHERE id = ?`
      : `UPDATE canvas_materials SET content = ?, block_json = ? WHERE id = ?`,
    origin ? [text, json, origin, materialId] : [text, json, materialId],
  );
}

/** 把一条材料整条搬到另一个观点下（叶子展开时的材料迁移，正文一个字不改）。 */
export async function updateMaterialCluster(
  materialId: string, clusterId: string, orderIndex: number,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_materials SET cluster_id = ?, order_index = ? WHERE id = ?`,
    [clusterId, orderIndex, materialId],
  );
}

/** 硬删一条材料（撤销靠调用方的删前快照，本层不留痕）。 */
export async function deleteMaterial(materialId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, `DELETE FROM canvas_materials WHERE id = ?`, [materialId]);
}
