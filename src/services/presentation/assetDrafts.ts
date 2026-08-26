/**
 * assetDrafts.ts — 三件资产创作工具的实现主体（画布资产 V2.1 · 批 4）
 *
 * 生命周期是四步：**草稿 → 预览 → 用户在对话里点头 → 发布**。三件工具各占一步，
 * 落脚点都是 canvas_asset_drafts；发布那一步才写 canvas_style_presets。
 *
 * V2.1 只开放 asset_kind='style_preset'——它只是一组画布 CSS 变量的覆盖值，不含可执行
 * 代码，所以豁免 approval_token（V2.2 的代码资产要过审批面板才发得出去）。template /
 * component 三件工具一律拒绝，宁可让模型撞一句明确的中文，也别让它以为写进去了。
 *
 * 三条纪律：
 *  1. **校验只有一份口径**：键落在 CANVAS_TOKEN_NAMES 白名单内、值过沙箱安全校验，
 *     两条都走 services/canvas/tokenSafety，与皮肤 / 组件 iframe 同源；
 *  2. **发布 ≠ 应用**：这里只往资产库里加一个不可变版本，画布换不换它由 present_outline
 *     的 canvas_style / style 引用说了算；
 *  3. **预览不落库**：只改内存里的 canvasStyleStore，用户点「退出预览」或换一次预览即恢复。
 */
import { McpToolError, asString, requiredArg } from '@reading/core/tools';
import { presentationHash } from '@reading/core/presentation';
import type { JsonValue } from '@reading/core/presentation';
import { CANVAS_TOKEN_NAMES, isSafeCanvasTokenValue, pickCanvasTokens } from '@/services/canvas/tokenSafety';
import { execWithRetry } from '@/services/canvas/dbUtil';
import { executeBatchAtomic, getDb } from '@/services/db';
import { useCanvasRegionStore } from '@/stores/canvasRegionStore';
import { useCanvasStyleStore } from '@/stores/canvasStyleStore';

/** 一条结构问题：形状同 core 的 PresentationValidationIssue，模型据此逐条改正。 */
export interface AssetDraftIssue {
  path: string;
  code: string;
  message: string;
}

export interface AssetDraftValidation {
  valid: boolean;
  issues: AssetDraftIssue[];
}

/** 样式预设草稿的 payload：落库前先归一（trim + 只留字符串值的 token）。 */
interface StylePresetPayload {
  name: string;
  description: string;
  tokens: Record<string, string>;
}

interface DraftRow {
  draft_id: string;
  asset_kind: string;
  asset_id: string;
  payload_json: string;
  content_hash: string;
  status: string;
}

const TOKEN_NAME_HINT = CANVAS_TOKEN_NAMES.join(' / ');

/** 只有校验过的草稿才发得出去：没校验的东西不进资产库。 */
const PUBLISHABLE_STATUS = ['validated', 'previewed'];

function requireStylePresetKind(kind: string): void {
  if (kind === 'style_preset') return;
  if (kind === 'template' || kind === 'component') {
    throw new McpToolError(
      `代码资产创作 V2.2 开放：asset_kind='${kind}' 现在还不能创作，本次没有任何写入。`
      + '当前只能创作样式预设（asset_kind=\'style_preset\'）。',
    );
  }
  throw new McpToolError(
    `asset_kind 只接受 'style_preset'（收到「${kind || '空'}」）；`
    + 'template / component 这类代码资产的创作 V2.2 才开放。',
  );
}

/** payload 归一：非对象、非字符串值一律当没给，交给校验去报。 */
function readPayload(raw: unknown): StylePresetPayload {
  const object = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const tokensRaw = object.tokens && typeof object.tokens === 'object' && !Array.isArray(object.tokens)
    ? object.tokens as Record<string, unknown>
    : {};
  const tokens: Record<string, string> = {};
  for (const [name, value] of Object.entries(tokensRaw)) {
    tokens[name] = typeof value === 'string' ? value.trim() : String(value ?? '');
  }
  return {
    name: asString(object.name).trim(),
    description: asString(object.description).trim(),
    tokens,
  };
}

/**
 * 结构校验：名字非空、至少覆盖一个变量、键在白名单内、值过沙箱安全校验。
 * 违规项逐条列明（模型只有知道是哪个键错了才改得动），且不会被采纳。
 */
function validateStylePreset(payload: StylePresetPayload): AssetDraftValidation {
  const issues: AssetDraftIssue[] = [];
  if (!payload.name) {
    issues.push({ path: 'payload.name', code: 'empty_name', message: '预设名不能为空' });
  }
  const names = Object.keys(payload.tokens);
  if (names.length === 0) {
    issues.push({
      path: 'payload.tokens',
      code: 'empty_tokens',
      message: `至少要覆盖一个画布变量，可用的键：${TOKEN_NAME_HINT}`,
    });
  }
  const allowed = new Set<string>(CANVAS_TOKEN_NAMES);
  for (const name of names) {
    if (!allowed.has(name)) {
      issues.push({
        path: `payload.tokens.${name}`,
        code: 'unknown_token',
        message: `不是画布 token 白名单里的变量名，这一条不会生效；可用的键：${TOKEN_NAME_HINT}`,
      });
      continue;
    }
    if (!isSafeCanvasTokenValue(payload.tokens[name])) {
      issues.push({
        path: `payload.tokens.${name}`,
        code: 'unsafe_value',
        message: '值不安全或为空：只能是颜色 / 数字 / 单位 / 字体族这类纯 CSS 值，'
          + '不能出现 `;` `{}` `@` `\\` 或 `url(`',
      });
    }
  }
  return { valid: issues.length === 0, issues };
}

/** content_hash 与画布呈现同一套规范化哈希（canonical 会把键排好序，这里直接喂对象）。 */
function payloadHash(payload: StylePresetPayload): string {
  return presentationHash(payload as unknown as JsonValue);
}

async function findDraft(draftId: string): Promise<DraftRow> {
  const db = await getDb();
  const rows = await db.select<DraftRow[]>(
    `SELECT draft_id, asset_kind, asset_id, payload_json, content_hash, status
     FROM canvas_asset_drafts WHERE draft_id = ?`,
    [draftId],
  );
  const row = rows[0];
  if (!row) throw new McpToolError(`找不到草稿「${draftId}」：id 可能抄错或已被清理，重新 upsert 一份。`);
  return row;
}

/** 预设换了值以后皮肤 iframe 得重拼一次 srcdoc（宿主那层内联变量走级联，不用管）。 */
async function rerenderLoadedRegions(): Promise<void> {
  const regionStore = useCanvasRegionStore.getState();
  if (!regionStore.loadedScopeKey) return;
  await Promise.all(regionStore.regions.map(region =>
    regionStore.rerender(region.id).catch(() => undefined)));
}

// ── upsert_canvas_asset_draft ────────────────────────────────────────────────

/**
 * 建 / 改一份草稿。校验通过直接置 validated（可以去预览或发布），不通过留在 draft 并把
 * 违规项原样带回——同一个 draft_id 改到通过为止，不必每改一次都新建。
 */
export async function upsertCanvasAssetDraft(args: Record<string, unknown>): Promise<unknown> {
  const kind = asString(args.asset_kind ?? args.assetKind).trim();
  requireStylePresetKind(kind);

  const draftId = asString(args.draft_id ?? args.draftId).trim();
  const existing = draftId ? await findDraft(draftId) : null;
  if (existing) requireStylePresetKind(existing.asset_kind);

  const payload = readPayload(args.payload);
  const validation = validateStylePreset(payload);
  const assetId = asString(args.asset_id ?? args.assetId).trim()
    || existing?.asset_id
    || crypto.randomUUID();
  const id = existing?.draft_id ?? crypto.randomUUID();
  const contentHash = payloadHash(payload);
  const status = validation.valid ? 'validated' : 'draft';
  const now = Date.now();
  const db = await getDb();

  if (existing) {
    await execWithRetry(
      db,
      `UPDATE canvas_asset_drafts
       SET asset_id = ?, payload_json = ?, content_hash = ?, status = ?, validation_json = ?, updated_at = ?
       WHERE draft_id = ?`,
      [assetId, JSON.stringify(payload), contentHash, status, JSON.stringify(validation), now, id],
    );
  } else {
    await execWithRetry(
      db,
      `INSERT INTO canvas_asset_drafts
        (draft_id, asset_kind, asset_id, payload_json, content_hash, status, validation_json,
         approval_token, created_at, updated_at)
       VALUES (?, 'style_preset', ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [id, assetId, JSON.stringify(payload), contentHash, status, JSON.stringify(validation), now, now],
    );
  }

  return {
    draft_id: id,
    asset_kind: 'style_preset',
    asset_id: assetId,
    status,
    content_hash: contentHash,
    validation,
    note: validation.valid
      ? '草稿已校验通过。下一步用 preview_canvas_asset_draft 让用户在画布上看一眼，'
        + '他点头之后再 publish_canvas_asset。'
      : '草稿有问题，本次没有校验通过：按 validation.issues 逐条改正，用同一个 draft_id 再调一次。'
        + '列出来的违规项即使发布也不会生效。',
  };
}

// ── preview_canvas_asset_draft ───────────────────────────────────────────────

/**
 * 临时把草稿的 token 套到正开着的画布上：只改内存（canvasStyleStore 的预览层），
 * 库里的画布样式一个字不动，用户点「退出预览」即恢复。
 *
 * 合并层级：主题 ⊕ 画布级预设 ⊕ **预览覆盖** ⊕ 区域级预设——预览压过画布级、不压区域级，
 * 与「预览的是一份画布级预设」这个语义一致。
 */
export async function previewCanvasAssetDraft(args: Record<string, unknown>): Promise<unknown> {
  const draftId = requiredArg(args, 'draft_id', 'draftId');
  const draft = await findDraft(draftId);
  requireStylePresetKind(draft.asset_kind);

  const payload = readPayload(JSON.parse(draft.payload_json) as unknown);
  const validation = validateStylePreset(payload);
  const now = Date.now();
  const db = await getDb();

  if (!validation.valid) {
    await execWithRetry(
      db,
      'UPDATE canvas_asset_drafts SET status = ?, validation_json = ?, updated_at = ? WHERE draft_id = ?',
      ['draft', JSON.stringify(validation), now, draftId],
    );
    return {
      draft_id: draftId,
      status: 'draft',
      validation,
      preview_applied: false,
      note: '草稿没通过校验，本次没有进入预览：按 validation.issues 改完，用同一个 draft_id 重新 upsert 再预览。',
    };
  }

  const styleStore = useCanvasStyleStore.getState();
  const opened = styleStore.loadedScopeKey !== null;
  styleStore.setPreview(payload.name, pickCanvasTokens(payload.tokens));
  await rerenderLoadedRegions();

  await execWithRetry(
    db,
    'UPDATE canvas_asset_drafts SET status = ?, validation_json = ?, updated_at = ? WHERE draft_id = ?',
    ['previewed', JSON.stringify(validation), now, draftId],
  );

  return {
    draft_id: draftId,
    status: 'previewed',
    validation,
    preview_applied: opened,
    note: (opened
      ? '已在用户正开着的画布上临时套用，画布上浮出了「退出预览」的入口，不落库。'
      : '用户此刻没开着画布视图，预览状态已记录，打开画布即可见。')
      + '样式预设无需审批，用户在对话里确认后即可 publish_canvas_asset。',
  };
}

// ── publish_canvas_asset ─────────────────────────────────────────────────────

/**
 * 发布：往 canvas_style_presets 加一个**不可变版本**（同 id 现有最大版本 +1，无则 1），
 * 草稿置 published。样式预设豁免 approval_token——用户在对话里点头就是这道闸。
 */
export async function publishCanvasAsset(args: Record<string, unknown>): Promise<unknown> {
  const draftId = requiredArg(args, 'draft_id', 'draftId');
  const draft = await findDraft(draftId);
  requireStylePresetKind(draft.asset_kind);
  if (!PUBLISHABLE_STATUS.includes(draft.status)) {
    throw new McpToolError(
      `草稿「${draftId}」当前状态是 ${draft.status}，还不能发布：`
      + '先用 upsert_canvas_asset_draft 改到校验通过（validated），或用 preview_canvas_asset_draft 预览一次。本次没有写入。',
    );
  }

  const payload = readPayload(JSON.parse(draft.payload_json) as unknown);
  const validation = validateStylePreset(payload);
  if (!validation.valid) {
    throw new McpToolError(
      '草稿的内容没通过校验，本次没有发布：'
      + validation.issues.map(issue => `${issue.path} ${issue.message}`).join('；'),
    );
  }

  const db = await getDb();
  const rows = await db.select<Array<{ max_version: number | null }>>(
    'SELECT MAX(version) AS max_version FROM canvas_style_presets WHERE id = ?',
    [draft.asset_id],
  );
  const version = Number(rows[0]?.max_version ?? 0) + 1;
  const now = Date.now();

  await executeBatchAtomic([
    {
      sql: `INSERT INTO canvas_style_presets
              (id, version, name, description, tokens_json, origin, status, created_at)
            VALUES (?, ?, ?, ?, ?, 'user', 'published', ?)`,
      params: [
        draft.asset_id, version, payload.name, payload.description,
        JSON.stringify(pickCanvasTokens(payload.tokens)), now,
      ],
      expected_rows: 1,
    },
    {
      sql: 'UPDATE canvas_asset_drafts SET status = ?, validation_json = ?, updated_at = ? WHERE draft_id = ?',
      params: ['published', JSON.stringify(validation), now, draftId],
      expected_rows: 1,
    },
  ]);

  // 发布收掉预览：库里已经有正式版本了，画布上不该继续挂着那条临时浮条
  useCanvasStyleStore.getState().clearPreview();
  await rerenderLoadedRegions();

  return {
    id: draft.asset_id,
    version,
    name: payload.name,
    status: 'published',
    note: '发布 ≠ 应用：画布不会自动换上它。要真的应用，重新调 inspect_canvas_presentation 拿最新 '
      + 'catalog_version，再用 present_outline 的 plan.canvas_style（整块画布）或 '
      + 'plan.issues[].style（单块区域）引用 {kind:\'style_preset\', id, version}。',
  };
}
