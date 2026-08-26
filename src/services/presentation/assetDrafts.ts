/**
 * assetDrafts.ts — 三件资产创作工具的实现主体（画布资产 V2.1 · 批 4；V2.2 · 批 5 扩到代码资产）
 *
 * 生命周期是四步：**草稿 → 预览 → 用户点头 → 发布**。三件工具各占一步，落脚点都是
 * canvas_asset_drafts；发布那一步才写正式资产表。
 *
 * **三类资产同走一道审核闸门**：预览之后一律置 needs_user_review 交给 App 的审核面板，
 * 用户批准后草稿上才会有 approval_token，publish 必须带着它、且与草稿的 content_hash 对得上。
 * 两类资产只在「预览是什么」这一步分道：
 *  - **style_preset**（一组画布 CSS 变量的覆盖值，不含可执行代码）：预览直接套到画布上，
 *    用户能当场看见效果，同时这份草稿进审核队列；
 *  - **template / component**（代码资产，要在沙箱里真跑）：预览只做校验与试渲染冒烟，
 *    跑得通才送审。
 *
 * 三条纪律：
 *  1. **校验只有一份口径**：样式走 services/canvas/tokenSafety（与皮肤 / 组件 iframe 同源），
 *     代码走 parseComponent / hasDynamicImport / findRemoteRefs / evaluateTemplate（与组件库、
 *     模板库入库时同一道闸门），这里不另写一套判据；
 *  2. **发布 ≠ 应用**：只往资产库里加一个版本，用不用它是 present_outline / 用户的事；
 *  3. **发布前重跑校验**：草稿表可能被直改，进正式表之前一律再验一遍，hash 对不上就拒。
 */
import { McpToolError, asString, requiredArg } from '@reading/core/tools';
import { presentationHash } from '@reading/core/presentation';
import type { JsonValue } from '@reading/core/presentation';
import {
  buildComponentSrcdoc, defaultsOf, findRemoteRefs, hasDynamicImport, parseComponent,
} from '@/services/canvas/componentManifest';
import { evaluateTemplate, renderTemplate } from '@/services/canvas/templateEngine';
import { CANVAS_TOKEN_NAMES, isSafeCanvasTokenValue, pickCanvasTokens } from '@/services/canvas/tokenSafety';
import { execWithRetry } from '@/services/canvas/dbUtil';
import { executeBatchAtomic, getDb } from '@/services/db';
import { useAssetReviewStore } from '@/stores/assetReviewStore';
import { useCanvasRegionStore } from '@/stores/canvasRegionStore';
import { useCanvasStyleStore } from '@/stores/canvasStyleStore';

/** 三种资产种类，与 canvas_asset_drafts.asset_kind 的 CHECK 同表。 */
export type CanvasAssetKind = 'style_preset' | 'template' | 'component';

/**
 * 一条问题：形状同 core 的 PresentationValidationIssue，多一个 kind 说清是哪一类拦下的。
 *  - schema：结构 / 契约不全（缺 name、说明书头解析不通、白名单外的变量名）
 *  - security：沙箱红线（不安全的 CSS 值、动态 import、远程引用）
 *  - runtime：代码跑不起来（模板求值抛错、试渲染失败）
 */
export interface AssetDraftIssue {
  path: string;
  code: string;
  kind: 'schema' | 'security' | 'runtime';
  message: string;
}

/** 不拦人的提醒（目前只有一条：内容与已发布资产完全一致）。 */
export interface AssetDraftWarning {
  code: string;
  message: string;
}

export interface AssetDraftValidation {
  valid: boolean;
  issues: AssetDraftIssue[];
  /** 没有提醒时整个字段都不出现，别让模型对着空数组多想 */
  warnings?: AssetDraftWarning[];
}

/** 用户在审核面板上的裁定；跟着 validation_json 一起存（见 readValidation）。 */
export type ReviewDecision = 'approve' | 'request_changes' | 'reject';

export interface AssetDraftReview {
  decision: ReviewDecision;
  note: string;
  at: number;
}

/** 落库的那份 JSON：校验结果 + 最近一次裁定（没裁定过就没有 review 字段）。 */
interface StoredValidation extends AssetDraftValidation {
  review?: AssetDraftReview;
}

/** 样式预设草稿的 payload：落库前先归一（trim + 只留字符串值的 token）。 */
interface StylePresetPayload {
  name: string;
  description: string;
  tokens: Record<string, string>;
}

/** 代码资产草稿的 payload：code 是整段资产源码（组件含说明书头，模板是模板源码）。 */
interface CodeAssetPayload {
  name: string;
  code: string;
}

type DraftPayload = StylePresetPayload | CodeAssetPayload;

interface DraftRow {
  draft_id: string;
  asset_kind: string;
  asset_id: string;
  payload_json: string;
  content_hash: string;
  status: string;
  validation_json: string | null;
  approval_token: string | null;
  updated_at: number;
}

const TOKEN_NAME_HINT = CANVAS_TOKEN_NAMES.join(' / ');

const ASSET_KINDS: CanvasAssetKind[] = ['style_preset', 'template', 'component'];

/**
 * 只有校验过的草稿才发得出去：没校验的东西不进资产库。三类资产口径一致——状态这一关之外
 * 还要过 requireApproval，实际能发的只有「送审并被批准过」的那一份。
 * previewed 是 v2.1 时样式预设的旧状态，留在清单里只为兼容库里的存量行。
 */
const PUBLISHABLE_STATUS: Record<CanvasAssetKind, string[]> = {
  style_preset: ['validated', 'previewed', 'needs_user_review'],
  template: ['validated', 'previewed', 'needs_user_review'],
  component: ['validated', 'previewed', 'needs_user_review'],
};

const REVIEW_NOTE = '已提交 App 审核面板，用户裁定后用 inspect_canvas_asset_review 查询结果';

function readKind(raw: string): CanvasAssetKind {
  const kind = raw.trim();
  if ((ASSET_KINDS as string[]).includes(kind)) return kind as CanvasAssetKind;
  throw new McpToolError(
    `asset_kind 只接受 'style_preset' / 'template' / 'component'（收到「${kind || '空'}」）。`,
  );
}

function isCodeAsset(kind: CanvasAssetKind): boolean {
  return kind === 'template' || kind === 'component';
}

const KIND_LABEL: Record<CanvasAssetKind, string> = {
  style_preset: '样式预设', template: '模板', component: '组件',
};

// ── 归一与校验 ───────────────────────────────────────────────────────────────

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

/** payload 归一：非对象、非字符串值一律当没给，交给校验去报。 */
function readStylePayload(raw: unknown): StylePresetPayload {
  const object = asRecord(raw);
  const tokensRaw = asRecord(object.tokens);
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

/** 代码资产的 payload：name 可不给（从说明书 / 模板声明里取），code 原样保留不 trim 内部。 */
function readCodePayload(raw: unknown): CodeAssetPayload {
  const object = asRecord(raw);
  return {
    name: asString(object.name).trim(),
    code: asString(object.code),
  };
}

function readPayload(kind: CanvasAssetKind, raw: unknown): DraftPayload {
  return kind === 'style_preset' ? readStylePayload(raw) : readCodePayload(raw);
}

const issue = (
  path: string, code: string, kind: AssetDraftIssue['kind'], message: string,
): AssetDraftIssue => ({ path, code, kind, message });

/**
 * 结构校验：名字非空、至少覆盖一个变量、键在白名单内、值过沙箱安全校验。
 * 违规项逐条列明（模型只有知道是哪个键错了才改得动），且不会被采纳。
 */
function validateStylePreset(payload: StylePresetPayload): AssetDraftIssue[] {
  const issues: AssetDraftIssue[] = [];
  if (!payload.name) {
    issues.push(issue('payload.name', 'empty_name', 'schema', '预设名不能为空'));
  }
  const names = Object.keys(payload.tokens);
  if (names.length === 0) {
    issues.push(issue(
      'payload.tokens', 'empty_tokens', 'schema',
      `至少要覆盖一个画布变量，可用的键：${TOKEN_NAME_HINT}`,
    ));
  }
  const allowed = new Set<string>(CANVAS_TOKEN_NAMES);
  for (const name of names) {
    if (!allowed.has(name)) {
      issues.push(issue(
        `payload.tokens.${name}`, 'unknown_token', 'schema',
        `不是画布 token 白名单里的变量名，这一条不会生效；可用的键：${TOKEN_NAME_HINT}`,
      ));
      continue;
    }
    if (!isSafeCanvasTokenValue(payload.tokens[name])) {
      issues.push(issue(
        `payload.tokens.${name}`, 'unsafe_value', 'security',
        '值不安全或为空：只能是颜色 / 数字 / 单位 / 字体族这类纯 CSS 值，'
        + '不能出现 `;` `{}` `@` `\\` 或 `url(`',
      ));
    }
  }
  return issues;
}

/**
 * 组件校验：说明书解析得通（与组件库入库同一道 parseComponent）+ 没有动态 import +
 * 没有远程引用。后两条是沙箱红线：iframe 的 CSP 已经把网线拔了，代码里还写着远程地址，
 * 到了画布上就是一块加载不出来的空白，不如在门口说清楚。
 */
function validateComponentCode(code: string): AssetDraftIssue[] {
  const issues: AssetDraftIssue[] = [];
  if (!code.trim()) {
    return [issue('payload.code', 'empty_code', 'schema', '组件代码不能为空')];
  }
  const parsed = parseComponent(code);
  if (!parsed.ok) {
    issues.push(issue('payload.code', 'invalid_manifest', 'schema', parsed.error));
  }
  if (hasDynamicImport(code)) {
    issues.push(issue(
      'payload.code', 'dynamic_import', 'security',
      '组件代码不允许动态加载外部模块（import() / importScripts）：组件沙箱禁网，'
      + '这条通道也一并封死，把依赖内联进代码里',
    ));
  }
  const remote = findRemoteRefs(parsed.ok ? parsed.body : code);
  if (remote.length) {
    issues.push(issue(
      'payload.code', 'remote_ref', 'security',
      `组件代码里有远程引用（${remote.slice(0, 3).join('、')}${remote.length > 3 ? ' 等' : ''}）：`
      + '沙箱禁网，这些资源加载不出来。把图片 / 字体转成 data: URI 内联，或删掉这些引用',
    ));
  }
  return issues;
}

/**
 * 模板校验：走 evaluateTemplate——它同时管契约（slotModel / layout / skin 齐全）和红线
 * （禁动态加载）。抛错就是不合格，原样把中文说明带回给模型。
 */
function validateTemplateCode(code: string): AssetDraftIssue[] {
  if (!code.trim()) {
    return [issue('payload.code', 'empty_code', 'schema', '模板代码不能为空')];
  }
  if (hasDynamicImport(code)) {
    return [issue(
      'payload.code', 'dynamic_import', 'security',
      '模板代码不允许动态加载外部模块（import() / importScripts）：模板在禁网的 Worker 里求值，'
      + '这条通道也一并封死',
    )];
  }
  try {
    evaluateTemplate(code);
  } catch (error) {
    return [issue('payload.code', 'evaluate_failed', 'runtime', message(error))];
  }
  return [];
}

function validateDraft(kind: CanvasAssetKind, payload: DraftPayload): AssetDraftValidation {
  const issues = kind === 'style_preset'
    ? validateStylePreset(payload as StylePresetPayload)
    : kind === 'component'
      ? validateComponentCode((payload as CodeAssetPayload).code)
      : validateTemplateCode((payload as CodeAssetPayload).code);
  return { valid: issues.length === 0, issues };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** content_hash 与画布呈现同一套规范化哈希（canonical 会把键排好序，这里直接喂对象）。 */
function payloadHash(payload: DraftPayload): string {
  return presentationHash(payload as unknown as JsonValue);
}

/**
 * 判重用的「内容哈希」，与 content_hash 是两回事：
 *  - 样式预设只看**生效的那批 token**（白名单外的键根本不生效），名字与说明不算内容；
 *  - 代码资产看归一后的源码（统一换行 + 去首尾空白），改个缩进不算换了个东西。
 */
function sourceHash(kind: CanvasAssetKind, payload: DraftPayload): string {
  if (kind === 'style_preset') {
    return presentationHash(
      pickCanvasTokens((payload as StylePresetPayload).tokens) as unknown as JsonValue,
    );
  }
  return presentationHash(normalizeCode((payload as CodeAssetPayload).code));
}

function normalizeCode(code: string): string {
  return code.replace(/\r\n?/g, '\n').trim();
}

interface PublishedAsset { id: string; version: number; name: string }

/**
 * 找一份内容完全一致的已发布资产。命中不拦人——用户可能就是要复制一份改名字——但要说出来：
 * 资产库里躺着两份一模一样的东西，之后谁也说不清该用哪个。
 */
async function findDuplicateAsset(
  kind: CanvasAssetKind, payload: DraftPayload,
): Promise<PublishedAsset | null> {
  const hash = sourceHash(kind, payload);
  const db = await getDb();
  if (kind === 'style_preset') {
    const rows = await db.select<Array<PublishedAsset & { tokens_json: string }>>(
      `SELECT id, version, name, tokens_json FROM canvas_style_presets
       WHERE status = 'published' ORDER BY id, version`,
    );
    for (const row of rows) {
      let tokens: Record<string, string> = {};
      try {
        tokens = pickCanvasTokens(JSON.parse(row.tokens_json) as Record<string, string>);
      } catch {
        continue;
      }
      if (presentationHash(tokens as unknown as JsonValue) === hash) {
        return { id: row.id, version: row.version, name: row.name };
      }
    }
    return null;
  }
  const table = kind === 'component' ? 'canvas_components' : 'canvas_templates';
  const rows = await db.select<Array<PublishedAsset & { source: string }>>(
    `SELECT id, version, name, source FROM ${table} ORDER BY created_at`,
  );
  const row = rows.find(item => presentationHash(normalizeCode(item.source ?? '')) === hash);
  return row ? { id: row.id, version: row.version, name: row.name } : null;
}

function duplicateWarning(kind: CanvasAssetKind, asset: PublishedAsset): AssetDraftWarning {
  return {
    code: 'duplicate_asset',
    message: `与已有${KIND_LABEL[kind]}「${asset.name}」（id=${asset.id}, v${asset.version}）`
      + '内容完全一致，建议直接复用那一份而不是新建：资产库里躺着两份一样的东西，'
      + '之后谁也说不清该用哪个。确实要另存一份就照常往下走。',
  };
}

const DRAFT_COLUMNS = `draft_id, asset_kind, asset_id, payload_json, content_hash, status,
  validation_json, approval_token, updated_at`;

async function findDraft(draftId: string): Promise<DraftRow> {
  const db = await getDb();
  const rows = await db.select<DraftRow[]>(
    `SELECT ${DRAFT_COLUMNS} FROM canvas_asset_drafts WHERE draft_id = ?`,
    [draftId],
  );
  const row = rows[0];
  if (!row) throw new McpToolError(`找不到草稿「${draftId}」：id 可能抄错或已被清理，重新 upsert 一份。`);
  return row;
}

/** 库里那份 validation_json：坏了 / 没有就当「没校验过也没裁定过」，不让面板炸在一行脏数据上。 */
function readValidation(raw: string | null): StoredValidation {
  if (!raw) return { valid: false, issues: [] };
  try {
    const parsed = JSON.parse(raw) as StoredValidation;
    return {
      valid: Boolean(parsed?.valid),
      issues: Array.isArray(parsed?.issues) ? parsed.issues : [],
      ...(Array.isArray(parsed?.warnings) && parsed.warnings.length
        ? { warnings: parsed.warnings } : {}),
      ...(parsed?.review ? { review: parsed.review } : {}),
    };
  } catch {
    return { valid: false, issues: [] };
  }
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
 * 建 / 改一份草稿。校验通过直接置 validated（可以去预览），不通过留在 draft 并把违规项
 * 原样带回——同一个 draft_id 改到通过为止，不必每改一次都新建。
 *
 * 改一次内容就把 approval_token 清空：token 是「用户批准的是**这一版**」的凭证，
 * 内容一变它就不再作数，得重走一遍审核面板。
 */
export async function upsertCanvasAssetDraft(args: Record<string, unknown>): Promise<unknown> {
  const kind = readKind(asString(args.asset_kind ?? args.assetKind));

  const draftId = asString(args.draft_id ?? args.draftId).trim();
  const existing = draftId ? await findDraft(draftId) : null;
  if (existing && existing.asset_kind !== kind) {
    throw new McpToolError(
      `草稿「${draftId}」是 ${KIND_LABEL[readKind(existing.asset_kind)]}草稿，`
      + `不能改成 ${KIND_LABEL[kind]}：换种类就新建一份草稿（不传 draft_id）。本次没有写入。`,
    );
  }

  const payload = readPayload(kind, args.payload);
  const validation = validateDraft(kind, payload);
  // 判重只在建 / 改草稿这一步做：越早说越省事，发布那一步再提醒已经晚了
  const duplicate = validation.valid ? await findDuplicateAsset(kind, payload) : null;
  if (duplicate) validation.warnings = [duplicateWarning(kind, duplicate)];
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
       SET asset_id = ?, payload_json = ?, content_hash = ?, status = ?, validation_json = ?,
           approval_token = NULL, updated_at = ?
       WHERE draft_id = ?`,
      [assetId, JSON.stringify(payload), contentHash, status, JSON.stringify(validation), now, id],
    );
  } else {
    await execWithRetry(
      db,
      `INSERT INTO canvas_asset_drafts
        (draft_id, asset_kind, asset_id, payload_json, content_hash, status, validation_json,
         approval_token, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [id, kind, assetId, JSON.stringify(payload), contentHash, status,
        JSON.stringify(validation), now, now],
    );
  }

  return {
    draft_id: id,
    asset_kind: kind,
    asset_id: assetId,
    status,
    content_hash: contentHash,
    validation,
    note: (duplicate ? `${duplicateWarning(kind, duplicate).message}\n` : '')
      + (!validation.valid
        ? '草稿有问题，本次没有校验通过：按 validation.issues 逐条改正，用同一个 draft_id 再调一次。'
          + '列出来的违规项即使发布也不会生效。'
        : isCodeAsset(kind)
          ? '草稿已通过校验。下一步用 preview_canvas_asset_draft 做试渲染并提交审核面板，'
            + '用户批准后才拿得到 approval_token，publish_canvas_asset 要带着它。'
          : '草稿已校验通过。下一步用 preview_canvas_asset_draft 让用户在画布上看一眼，'
            + '同时这份草稿会进审核面板；用户批准后才拿得到 approval_token，'
            + 'publish_canvas_asset 要带着它。'),
  };
}

// ── preview_canvas_asset_draft ───────────────────────────────────────────────

/**
 * 临时把样式草稿的 token 套到正开着的画布上：只改内存（canvasStyleStore 的预览层），
 * 库里的画布样式一个字不动，用户点「退出预览」即恢复。套完随即送审——AI 生成的资产一律
 * 由用户在面板上过目一遍，样式预设也不例外，画布上那一眼是给他做判断的依据，不是批准本身。
 *
 * 合并层级：主题 ⊕ 画布级预设 ⊕ **预览覆盖** ⊕ 区域级预设——预览压过画布级、不压区域级，
 * 与「预览的是一份画布级预设」这个语义一致。
 */
export async function previewCanvasAssetDraft(args: Record<string, unknown>): Promise<unknown> {
  const draftId = requiredArg(args, 'draft_id', 'draftId');
  const draft = await findDraft(draftId);
  const kind = readKind(draft.asset_kind);

  const payload = readPayload(kind, JSON.parse(draft.payload_json) as unknown);
  const validation = validateDraft(kind, payload);
  const now = Date.now();
  const db = await getDb();

  if (isCodeAsset(kind)) return previewCodeAsset(draft, kind, payload as CodeAssetPayload, validation);

  if (!validation.valid) {
    await execWithRetry(
      db,
      'UPDATE canvas_asset_drafts SET status = ?, validation_json = ?, updated_at = ? WHERE draft_id = ?',
      ['draft', JSON.stringify(validation), now, draftId],
    );
    return {
      draft_id: draftId,
      asset_kind: kind,
      status: 'draft',
      validation,
      preview_applied: false,
      note: '草稿没通过校验，本次没有进入预览：按 validation.issues 改完，用同一个 draft_id 重新 upsert 再预览。',
    };
  }

  const stylePayload = payload as StylePresetPayload;
  const styleStore = useCanvasStyleStore.getState();
  const opened = styleStore.loadedScopeKey !== null;
  styleStore.setPreview(stylePayload.name, pickCanvasTokens(stylePayload.tokens));
  await rerenderLoadedRegions();

  await execWithRetry(
    db,
    'UPDATE canvas_asset_drafts SET status = ?, validation_json = ?, updated_at = ? WHERE draft_id = ?',
    ['needs_user_review', JSON.stringify(validation), now, draftId],
  );
  await useAssetReviewStore.getState().openForReview();

  return {
    draft_id: draftId,
    asset_kind: kind,
    status: 'needs_user_review',
    validation,
    preview_applied: opened,
    note: (opened
      ? '已在用户正开着的画布上临时套用，画布上浮出了「退出预览」的入口，不落库。'
      : '用户此刻没开着画布视图，预览状态已记录，打开画布即可见。')
      + REVIEW_NOTE,
  };
}

/**
 * 代码资产的预览 = **试渲染冒烟 + 送审**：组件拼一次沙箱 srcdoc、模板按自带的样例槽位跑一次
 * 完整布局（同模板库面板的预览路径），跑得通才算过。跑通之后草稿置 needs_user_review——
 * 代码要在用户机器上真执行，这一关只能由人裁定，模型自己说了不算。
 */
async function previewCodeAsset(
  draft: DraftRow,
  kind: CanvasAssetKind,
  payload: CodeAssetPayload,
  validation: AssetDraftValidation,
): Promise<unknown> {
  const issues = [...validation.issues];
  if (!issues.length) issues.push(...smokeRender(kind, payload.code));
  const result: AssetDraftValidation = { valid: issues.length === 0, issues };
  const status = result.valid ? 'needs_user_review' : 'draft';
  const db = await getDb();
  await execWithRetry(
    db,
    'UPDATE canvas_asset_drafts SET status = ?, validation_json = ?, updated_at = ? WHERE draft_id = ?',
    [status, JSON.stringify(result), Date.now(), draft.draft_id],
  );
  // 送审即把审核面板拉到用户面前（他没开着画布视图的话，面板会在下次打开画布时浮出来）
  if (result.valid) await useAssetReviewStore.getState().openForReview();

  return {
    draft_id: draft.draft_id,
    asset_kind: kind,
    status,
    validation: result,
    message: result.valid
      ? REVIEW_NOTE
      : `${KIND_LABEL[kind]}草稿没通过校验或试渲染，本次没有送审：按 validation.issues 改完，`
        + '用同一个 draft_id 重新 upsert 再预览。',
  };
}

/** 试渲染：组件拼得出沙箱文档即算过；模板要真跑一遍 layout + skin。 */
function smokeRender(kind: CanvasAssetKind, code: string): AssetDraftIssue[] {
  try {
    if (kind === 'component') {
      const parsed = parseComponent(code);
      if (!parsed.ok) return [issue('payload.code', 'invalid_manifest', 'schema', parsed.error)];
      buildComponentSrcdoc(parsed.body, defaultsOf(parsed.manifest.fields));
    } else {
      renderTemplate(code);
    }
  } catch (error) {
    return [issue('payload.code', 'render_failed', 'runtime', `试渲染失败：${message(error)}`)];
  }
  return [];
}

// ── publish_canvas_asset ─────────────────────────────────────────────────────

/**
 * 发布。样式预设往 canvas_style_presets 加一个**不可变版本**（同 id 现有最大版本 +1），
 * 代码资产则原地更新 canvas_components / canvas_templates 那一行并把 version +1
 * （旧版本由画布上已插入的快照持有，见 v96 注释）。草稿一律置 published。
 *
 * 三类资产一律要带 approval_token：它是用户在审核面板上批准**这一版内容**的凭证，
 * 缺了、对不上、或草稿在批准之后被改过，都直接拒，且一行都不写。
 */
export async function publishCanvasAsset(args: Record<string, unknown>): Promise<unknown> {
  const draftId = requiredArg(args, 'draft_id', 'draftId');
  const draft = await findDraft(draftId);
  const kind = readKind(draft.asset_kind);
  if (!PUBLISHABLE_STATUS[kind].includes(draft.status)) {
    throw new McpToolError(
      `草稿「${draftId}」当前状态是 ${draft.status}，还不能发布：`
      + '先用 upsert_canvas_asset_draft 改到校验通过（validated），或用 preview_canvas_asset_draft 预览一次。本次没有写入。',
    );
  }

  const payload = readPayload(kind, JSON.parse(draft.payload_json) as unknown);
  // 草稿表可能被直改：进正式表之前一律重验一遍，并核对内容与登记的哈希是否还对得上
  const validation = validateDraft(kind, payload);
  if (!validation.valid) {
    throw new McpToolError(
      '草稿的内容没通过校验，本次没有发布：'
      + validation.issues.map(item => `${item.path} ${item.message}`).join('；'),
    );
  }
  const contentHash = payloadHash(payload);
  requireApproval(args, draft, contentHash);

  if (isCodeAsset(kind)) {
    return publishCodeAsset(draft, kind, payload as CodeAssetPayload, validation);
  }
  return publishStylePreset(draft, payload as StylePresetPayload, validation);
}

/** 审批闸门：token 必须在草稿上、必须原样对上、且草稿内容与登记的哈希没变过。 */
function requireApproval(
  args: Record<string, unknown>, draft: DraftRow, contentHash: string,
): void {
  const token = asString(args.approval_token ?? args.approvalToken).trim();
  if (!token) {
    throw new McpToolError(
      '发布必须带 approval_token，本次没有写入：先用 preview_canvas_asset_draft 送审，'
      + `${REVIEW_NOTE}，批准后返回里会给出 approval_token。`,
    );
  }
  if (!draft.approval_token || draft.approval_token !== token) {
    throw new McpToolError(
      `approval_token 与草稿「${draft.draft_id}」对不上，本次没有写入：`
      + 'token 只能来自用户在审核面板上的批准，不能自己编。用 inspect_canvas_asset_review 查这份草稿的裁定结果。',
    );
  }
  if (draft.content_hash !== contentHash) {
    throw new McpToolError(
      `草稿「${draft.draft_id}」的内容在批准之后被改过（content_hash 对不上），本次没有写入：`
      + '重新 preview_canvas_asset_draft 送审，让用户看着改后的这一版再批一次。',
    );
  }
}

async function publishStylePreset(
  draft: DraftRow, payload: StylePresetPayload, validation: AssetDraftValidation,
): Promise<unknown> {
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
    draftPublishedStatement(draft.draft_id, validation, now),
  ]);

  // 发布收掉预览：库里已经有正式版本了，画布上不该继续挂着那条临时浮条
  useCanvasStyleStore.getState().clearPreview();
  await rerenderLoadedRegions();

  return {
    id: draft.asset_id,
    version,
    name: payload.name,
    asset_kind: 'style_preset',
    status: 'published',
    note: '发布 ≠ 应用：画布不会自动换上它。要真的应用，重新调 inspect_canvas_presentation 拿最新 '
      + 'catalog_version，再用 present_outline 的 plan.canvas_style（整块画布）或 '
      + 'plan.issues[].style（单块区域）引用 {kind:\'style_preset\', id, version}。',
  };
}

async function publishCodeAsset(
  draft: DraftRow, kind: CanvasAssetKind, payload: CodeAssetPayload, validation: AssetDraftValidation,
): Promise<unknown> {
  const table = kind === 'component' ? 'canvas_components' : 'canvas_templates';
  const db = await getDb();
  const rows = await db.select<Array<{ version: number }>>(
    `SELECT version FROM ${table} WHERE id = ?`, [draft.asset_id],
  );
  const existing = rows[0];
  const version = existing ? Number(existing.version) + 1 : 1;
  const now = Date.now();

  const assetStatement = kind === 'component'
    ? componentStatement(draft.asset_id, payload, Boolean(existing), version, now)
    : templateStatement(draft.asset_id, payload, Boolean(existing), version, now);
  await executeBatchAtomic([assetStatement.statement, draftPublishedStatement(draft.draft_id, validation, now)]);

  return {
    id: draft.asset_id,
    version,
    name: assetStatement.name,
    asset_kind: kind,
    status: 'published',
    note: kind === 'component'
      ? '发布 ≠ 应用：卡片上不会自动多出这个组件。要用它，重新调 inspect_canvas_presentation 拿最新 '
        + 'catalog_version，再用 present_outline 在内容块里引用 {kind:\'component\', id, version}。'
      : '发布 ≠ 应用：画布上不会自动长出这块布局。要用它，重新调 inspect_canvas_presentation 拿最新 '
        + 'catalog_version，再用 present_outline 在议题上引用 {kind:\'template\', id, version}。'
        + '用户模板没有槽位数据契约，slot_data 给空对象即可。',
  };
}

function componentStatement(
  id: string, payload: CodeAssetPayload, exists: boolean, version: number, now: number,
) {
  const parsed = parseComponent(payload.code);
  if (!parsed.ok) throw new McpToolError(`组件代码解析失败，本次没有写入：${parsed.error}`);
  const name = payload.name || parsed.manifest.name;
  const fields = JSON.stringify(parsed.manifest.fields);
  return {
    name,
    statement: exists
      ? {
          sql: `UPDATE canvas_components
                SET name = ?, height = ?, fields_json = ?, body = ?, source = ?, version = ?
                WHERE id = ?`,
          params: [name, parsed.manifest.height, fields, parsed.body, payload.code, version, id],
          expected_rows: 1,
        }
      : {
          sql: `INSERT INTO canvas_components
                  (id, name, height, fields_json, body, source, created_at, version, origin)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'user')`,
          params: [id, name, parsed.manifest.height, fields, parsed.body, payload.code, now],
          expected_rows: 1,
        },
  };
}

function templateStatement(
  id: string, payload: CodeAssetPayload, exists: boolean, version: number, now: number,
) {
  let manifest;
  try {
    manifest = evaluateTemplate(payload.code).manifest;
  } catch (error) {
    throw new McpToolError(`模板代码求值失败，本次没有写入：${message(error)}`);
  }
  const name = payload.name || manifest.name;
  return {
    name,
    statement: exists
      ? {
          sql: 'UPDATE canvas_templates SET name = ?, slot_model = ?, source = ?, version = ? WHERE id = ?',
          params: [name, manifest.slotModel, payload.code, version, id],
          expected_rows: 1,
        }
      : {
          sql: `INSERT INTO canvas_templates (id, name, slot_model, source, created_at, version, origin)
                VALUES (?, ?, ?, ?, ?, 1, 'user')`,
          params: [id, name, manifest.slotModel, payload.code, now],
          expected_rows: 1,
        },
  };
}

/** 发布后草稿收尾：置 published 并把 token 作废（一份批准只兑一次）。 */
function draftPublishedStatement(draftId: string, validation: AssetDraftValidation, now: number) {
  return {
    sql: `UPDATE canvas_asset_drafts
          SET status = ?, validation_json = ?, approval_token = NULL, updated_at = ?
          WHERE draft_id = ?`,
    params: ['published', JSON.stringify(validation), now, draftId],
    expected_rows: 1,
  };
}

// ── 审核面板的数据通路（画布资产 V2.2 · 批 6）────────────────────────────────

/** 一条待审草稿，喂给 App 的资产审核面板（App 侧口径用 camelCase，工具返回才用蛇形）。 */
export interface AssetReviewDraft {
  draftId: string;
  assetKind: CanvasAssetKind;
  assetId: string;
  /** 显示名：payload 没给就从说明书 / 模板声明里取，取不出就「未命名」 */
  name: string;
  /** 代码资产的源码；样式预设恒为空串 */
  code: string;
  /** 样式预设生效的那批 token；代码资产恒为空对象 */
  tokens: Record<string, string>;
  /** 样式预设的意图说明；代码资产恒为空串 */
  description: string;
  contentHash: string;
  updatedAt: number;
  validation: AssetDraftValidation;
}

const REVIEW_STATUS: Record<ReviewDecision, string> = {
  approve: 'needs_user_review',   // 批准不改状态：token 在，publish 即可过闸
  request_changes: 'draft',
  reject: 'rejected',
};

/** 名字从源码里取：解析不通就退回 payload.name，再不行给个占位（面板要有东西显示）。 */
function displayName(kind: CanvasAssetKind, payload: CodeAssetPayload): string {
  if (payload.name) return payload.name;
  try {
    if (kind === 'component') {
      const parsed = parseComponent(payload.code);
      return parsed.ok ? parsed.manifest.name : '未命名组件';
    }
    return evaluateTemplate(payload.code).manifest.name || '未命名模板';
  } catch {
    return kind === 'component' ? '未命名组件' : '未命名模板';
  }
}

/**
 * 待用户裁定的草稿，三类资产都在里面（AI 生成的东西一律过目一遍，样式预设也不例外）。
 * 已经批准过的（票据还挂在草稿上，等 AI 去发布）不再算「待裁定」，从队列里退出。
 */
export async function listDraftsForReview(): Promise<AssetReviewDraft[]> {
  const db = await getDb();
  const rows = await db.select<DraftRow[]>(
    `SELECT ${DRAFT_COLUMNS} FROM canvas_asset_drafts
     WHERE status = 'needs_user_review' AND approval_token IS NULL
     ORDER BY updated_at DESC`,
  );
  return rows.map(row => {
    const kind = readKind(row.asset_kind);
    const raw = JSON.parse(row.payload_json) as unknown;
    const stored = readValidation(row.validation_json);
    const common = {
      draftId: row.draft_id,
      assetKind: kind,
      assetId: row.asset_id,
      contentHash: row.content_hash,
      updatedAt: Number(row.updated_at),
      validation: { valid: stored.valid, issues: stored.issues },
    };
    if (kind === 'style_preset') {
      const payload = readStylePayload(raw);
      return {
        ...common,
        name: payload.name || '未命名预设',
        code: '',
        tokens: pickCanvasTokens(payload.tokens),
        description: payload.description,
      };
    }
    const payload = readCodePayload(raw);
    return {
      ...common,
      name: displayName(kind, payload),
      code: payload.code,
      tokens: {},
      description: '',
    };
  });
}

/**
 * 随机 32 字节的批准凭证。它只是「用户看过并批准了**这一版**」的一次性票据：
 * 改一次草稿（upsert）或兑现一次（publish 成功）都会把它抹掉。
 */
function mintApprovalToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * 用户在审核面板上的三种裁定，落到草稿行上：
 *  - approve：签发 approval_token，状态仍是 needs_user_review——发布是 AI 拿着 token 去做的事，
 *    这里只发票据，不替它发布；
 *  - request_changes：打回 draft，意见存进 validation_json 的 review 字段，AI 用
 *    inspect_canvas_asset_review 查得到；
 *  - reject：置 rejected，终态，同一份草稿不再送审。
 */
export async function resolveDraftReview(
  draftId: string, decision: ReviewDecision, note = '',
): Promise<{ status: string; approvalToken: string | null }> {
  const draft = await findDraft(draftId);
  if (draft.status !== 'needs_user_review') {
    throw new McpToolError(
      `草稿「${draftId}」当前状态是 ${draft.status}，不在待审队列里，本次没有裁定。`,
    );
  }
  const now = Date.now();
  const status = REVIEW_STATUS[decision];
  const approvalToken = decision === 'approve' ? mintApprovalToken() : null;
  const stored = readValidation(draft.validation_json);
  const validation: StoredValidation = {
    valid: stored.valid,
    issues: stored.issues,
    review: { decision, note: note.trim(), at: now },
  };

  const db = await getDb();
  await execWithRetry(
    db,
    `UPDATE canvas_asset_drafts
     SET status = ?, approval_token = ?, validation_json = ?, updated_at = ?
     WHERE draft_id = ?`,
    [status, approvalToken, JSON.stringify(validation), now, draftId],
  );
  return { status, approvalToken };
}

// ── inspect_canvas_asset_review ──────────────────────────────────────────────

/** 一句话说清「现在轮到谁动」——模型只看这一句决定下一步做什么。 */
function reviewNote(status: string, hasToken: boolean, review?: AssetDraftReview): string {
  if (hasToken) {
    return '用户已批准这一版：把 approval_token 原样带进 publish_canvas_asset 即可发布。'
      + 'token 一次性——发布成功或再改一次草稿它就作废。';
  }
  switch (status) {
    case 'needs_user_review':
      return '已送审，用户还没裁定。别催也别反复轮询：先去做别的，隔一会儿再查一次。';
    case 'draft':
      return review?.decision === 'request_changes'
        ? '用户要求修改：按 review_note 改完，用同一个 draft_id 重新 upsert_canvas_asset_draft，'
          + '再 preview_canvas_asset_draft 送审一次。'
        : '这份草稿还没送审（或没通过校验）：先按 validation.issues 改好，再 preview_canvas_asset_draft 送审。';
    case 'rejected':
      return '用户放弃了这份草稿，这是终态。别把同一份内容再送审一次，除非他改口要你重做。';
    case 'published':
      return '这份草稿已经发布过了，token 也已兑现。要再改就新建一份草稿。';
    default:
      return '这份草稿还没送审：先 preview_canvas_asset_draft 让用户看一眼并提交审核面板。';
  }
}

/**
 * 查一份草稿的审核结果。送审之后，模型靠它知道用户批没批、有没有留意见，
 * 批准了才拿得到 approval_token（token 只在这里发得出来，publish 认它）。
 */
export async function inspectCanvasAssetReview(args: Record<string, unknown>): Promise<unknown> {
  const draftId = requiredArg(args, 'draft_id', 'draftId');
  const draft = await findDraft(draftId);
  const kind = readKind(draft.asset_kind);
  const stored = readValidation(draft.validation_json);
  const review = stored.review;
  const hasToken = Boolean(draft.approval_token);

  return {
    draft_id: draft.draft_id,
    asset_kind: kind,
    asset_id: draft.asset_id,
    status: draft.status,
    content_hash: draft.content_hash,
    has_approval_token: hasToken,
    ...(hasToken ? { approval_token: draft.approval_token } : {}),
    ...(review ? { review_decision: review.decision } : {}),
    ...(review?.note ? { review_note: review.note } : {}),
    validation: { valid: stored.valid, issues: stored.issues },
    note: reviewNote(draft.status, hasToken, review),
  };
}
