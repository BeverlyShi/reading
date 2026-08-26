/**
 * assetInventory.ts — 「我的资产」面板的数据通路（画布资产 V2.2 · 批 7）
 *
 * 三类资产散在三张表里（canvas_style_presets / canvas_templates / canvas_components），
 * 加上还没发出去的草稿（canvas_asset_drafts），这里把它们拉平成同一种行，让用户在一个列表里
 * 看清「我这台机器上到底有些什么」。
 *
 * 两条纪律：
 *  1. **删除不追已应用的画布**。三类资产一律软删，置 status='retired'（样式预设已套用的画布
 *     按 (id,version) 取值，不过滤 status；模板 / 组件插到画布上的是 source 快照，与库记录
 *     早就没有引用关系）。删除只是「以后别再选它了」，随时可以 restoreCanvasAsset 收回来。
 *  2. **改名不产生新版本**。名字不参与任何内容哈希（草稿的 content_hash 只管审批绑定，
 *     发布后的资产靠 (id, version) 认身份），所以改名就是原地改一列。样式预设一个 id 下所有
 *     版本一起改：同一份资产在目录里不该有两个名字。
 */
import { deleteComponent, restoreComponent } from '@/services/canvas/componentLibrary';
import { deleteTemplate, restoreTemplate } from '@/services/canvas/templateLibrary';
import { execWithRetry } from '@/services/canvas/dbUtil';
import { getDb } from '@/services/db';
import { isTauri } from '@/services/env';
import type { CanvasAssetKind } from './assetDrafts';

/** 已发布资产 = published / retired；草稿沿用 canvas_asset_drafts.status 的原话。 */
export type AssetInventoryStatus =
  | 'published' | 'retired'
  | 'draft' | 'validated' | 'previewed' | 'needs_user_review' | 'rejected';

export interface AssetVersionRow {
  version: number;
  name: string;
  status: string;
  createdAt: number;
}

/** 列表里的一行。草稿行有 draftId，已发布资产没有。 */
export interface AssetInventoryItem {
  /** 列表 key：草稿用 draft:<draft_id>，资产用 <kind>:<id> */
  key: string;
  kind: CanvasAssetKind;
  id: string;
  draftId: string | null;
  name: string;
  version: number | null;
  status: AssetInventoryStatus;
  published: boolean;
  updatedAt: number;
  /** 预览用：代码资产的源码 */
  source: string;
  /** 预览用：样式预设生效的那批变量 */
  tokens: Record<string, string>;
  description: string;
  /** 样式预设一版一行，这里给同 id 的全部版本（新的在前）；代码资产恒为空 */
  versions: AssetVersionRow[];
}

interface StylePresetRow {
  id: string; version: number; name: string; description: string;
  tokens_json: string; status: string; created_at: number;
}

interface CodeAssetRow {
  id: string; name: string; source: string; version: number; origin: string;
  status: string; created_at: number;
}

interface DraftRow {
  draft_id: string; asset_kind: string; asset_id: string;
  payload_json: string; status: string; updated_at: number;
}

function parseTokens(json: string): Record<string, string> {
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const tokens: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed ?? {})) {
      if (typeof value === 'string') tokens[name] = value;
    }
    return tokens;
  } catch {
    return {};
  }
}

/**
 * 样式预设一版一行：列表上只出现最新那一版，历史版本挂在 versions 上给用户翻。
 * 整份 id 都 retired 才算「已删除」，否则按 published 显示。
 */
function foldStylePresets(rows: StylePresetRow[]): AssetInventoryItem[] {
  const byId = new Map<string, StylePresetRow[]>();
  for (const row of rows) {
    const group = byId.get(row.id) ?? [];
    group.push(row);
    byId.set(row.id, group);
  }
  return [...byId.entries()].map(([id, group]) => {
    const ordered = [...group].sort((a, b) => Number(b.version) - Number(a.version));
    const latest = ordered[0];
    const published = ordered.some(row => row.status === 'published');
    return {
      key: `style_preset:${id}`,
      kind: 'style_preset' as const,
      id,
      draftId: null,
      name: latest.name,
      version: Number(latest.version),
      status: published ? 'published' as const : 'retired' as const,
      published,
      updatedAt: Number(latest.created_at),
      source: '',
      tokens: parseTokens(latest.tokens_json),
      description: latest.description ?? '',
      versions: ordered.map(row => ({
        version: Number(row.version),
        name: row.name,
        status: row.status,
        createdAt: Number(row.created_at),
      })),
    };
  });
}

function toCodeItem(kind: 'template' | 'component', row: CodeAssetRow): AssetInventoryItem {
  const published = row.status !== 'retired';
  return {
    key: `${kind}:${row.id}`,
    kind,
    id: row.id,
    draftId: null,
    name: row.name,
    version: Number(row.version) || 1,
    status: published ? 'published' : 'retired',
    published,
    updatedAt: Number(row.created_at),
    source: row.source,
    tokens: {},
    description: '',
    versions: [],
  };
}

function toDraftItem(row: DraftRow): AssetInventoryItem {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  const kind = row.asset_kind as CanvasAssetKind;
  const name = typeof payload.name === 'string' && payload.name.trim()
    ? payload.name.trim() : '未命名草稿';
  return {
    key: `draft:${row.draft_id}`,
    kind,
    id: row.asset_id,
    draftId: row.draft_id,
    name,
    version: null,
    status: row.status as AssetInventoryStatus,
    published: false,
    updatedAt: Number(row.updated_at),
    source: typeof payload.code === 'string' ? payload.code : '',
    tokens: kind === 'style_preset' ? parseTokens(JSON.stringify(payload.tokens ?? {})) : {},
    description: typeof payload.description === 'string' ? payload.description : '',
    versions: [],
  };
}

/**
 * 全部个人资产：已发布的三类 + 还没发出去的草稿（published 的草稿不再列——它已经在资产
 * 那一行里了）。软删掉的也在列表里（标成 retired，可以恢复），只是别处的库面板与 Catalog
 * 选不到它。内置模板不进这个列表，那是代码里的东西，用户删不掉也改不了名。
 */
export async function listCanvasAssets(): Promise<AssetInventoryItem[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const [presets, templates, components, drafts] = await Promise.all([
    db.select<StylePresetRow[]>(
      `SELECT id, version, name, description, tokens_json, status, created_at
       FROM canvas_style_presets ORDER BY id, version`,
    ),
    db.select<CodeAssetRow[]>(
      `SELECT id, name, source, version, origin, status, created_at FROM canvas_templates
       WHERE origin = 'user' ORDER BY created_at`,
    ),
    db.select<CodeAssetRow[]>(
      `SELECT id, name, source, version, origin, status, created_at FROM canvas_components
       WHERE origin = 'user' ORDER BY created_at`,
    ),
    db.select<DraftRow[]>(
      `SELECT draft_id, asset_kind, asset_id, payload_json, status, updated_at
       FROM canvas_asset_drafts WHERE status <> 'published' ORDER BY updated_at DESC`,
    ),
  ]);
  return [
    ...foldStylePresets(presets),
    ...templates.map(row => toCodeItem('template', row)),
    ...components.map(row => toCodeItem('component', row)),
    ...drafts.map(toDraftItem),
  ].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 改名：原地改一列，不产生新版本（名字不参与内容哈希，见文件头）。草稿不支持改名。 */
export async function renameCanvasAsset(item: AssetInventoryItem, name: string): Promise<void> {
  const next = name.trim();
  if (!next) throw new Error('名字不能为空');
  if (item.draftId) throw new Error('草稿的名字跟着内容走，改名请让 AI 改草稿本身');
  if (!isTauri()) return;
  const db = await getDb();
  if (item.kind === 'style_preset') {
    // 同 id 的历史版本一起改：一份资产在目录里不该有两个名字
    await execWithRetry(db, 'UPDATE canvas_style_presets SET name = ? WHERE id = ?', [next, item.id]);
    return;
  }
  const table = item.kind === 'component' ? 'canvas_components' : 'canvas_templates';
  await execWithRetry(db, `UPDATE ${table} SET name = ? WHERE id = ?`, [next, item.id]);
}

/**
 * 删除。三类已发布资产一律置 retired（已套用它的画布照常渲染，只是以后选不到了），
 * 模板 / 组件走库里那两个删除函数；草稿没有「以后」可言，直接删行。
 */
export async function deleteCanvasAsset(item: AssetInventoryItem): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  if (item.draftId) {
    await execWithRetry(db, 'DELETE FROM canvas_asset_drafts WHERE draft_id = ?', [item.draftId]);
    return;
  }
  if (item.kind === 'style_preset') {
    await execWithRetry(
      db, "UPDATE canvas_style_presets SET status = 'retired' WHERE id = ?", [item.id],
    );
    return;
  }
  if (item.kind === 'component') await deleteComponent(item.id);
  else await deleteTemplate(item.id);
}

/**
 * 恢复：把软删掉的资产放回在册。样式预设同 id 的全部版本一起放回（删的时候也是一起退的）。
 * 草稿删除即销行，没有东西可恢复。
 */
export async function restoreCanvasAsset(item: AssetInventoryItem): Promise<void> {
  if (item.draftId) throw new Error('草稿删掉就没了，恢复不回来');
  if (!isTauri()) return;
  if (item.kind === 'style_preset') {
    const db = await getDb();
    await execWithRetry(
      db, "UPDATE canvas_style_presets SET status = 'published' WHERE id = ?", [item.id],
    );
    return;
  }
  if (item.kind === 'component') await restoreComponent(item.id);
  else await restoreTemplate(item.id);
}
