import {
  PRESENTATION_SCHEMA_VERSION,
  cardPresentationSummary,
  validateComponentConstraints,
  validatePresentationStructure,
  validatePresentOutlineRequest,
  validateStylePresetRefs,
  validateTemplateConstraints,
  type CardBlockPlan,
  type ClaimPresentationPlan,
  type ConflictResolution,
  type JsonObject,
  type JsonValue,
  type PresentationApplyItem,
  type PresentationApplyResult,
  type PresentationAssetRef,
  type PresentationCatalog,
  type PresentationConflict,
  type PresentationConflictKind,
  type PresentationError,
  type PresentationPlan,
  type PresentationWarning,
  type PresentOutlineRequest,
} from '@reading/core/presentation';
import { readOutlineTree } from '@reading/core/commands/outline';
import { planPresentationCleanup } from '@reading/core/commands/presentationCleanup';
import type { OutlineSnapshot } from '@reading/core/outline';
import { executeBatchAtomic, getDb, type BatchStatement } from '@/services/db';
import { scopeKey } from '@/services/canvasService';
import type { RawSlot } from '@/services/canvas/templateEngine';
import { buildClaimDocJson } from '@/services/outline/cardContent';
import { useCanvasCardStore } from '@/stores/canvasCardStore';
import { useCanvasRegionStore } from '@/stores/canvasRegionStore';
import {
  blockComponentData,
  blockContentValue,
  blockPresentationValue,
  cardBlockToDocNode,
  countUserBlocks,
  detachPresentationBlock,
  findGeneratedBlocks,
  generatedBlockId,
  reconcilePresentationDocument,
  withComponentData,
  type ComponentSnapshot,
  type PresentationDocNode,
} from './cardReconciler';
import {
  aspectKey,
  detectPresentationConflict,
  loadPresentationSnapshot,
  presentationHash,
  stablePresentationId,
  type AspectRow,
  type BindingRow,
  type CardRow,
  type PresentationSnapshot,
  type RegionRow,
} from './state';
import {
  getBuiltinTemplateRuntime,
  readCanvasPresentationContext,
  resolveTemplateRuntimes,
} from './catalog';
import type { CanvasTemplate } from '@/services/canvas/templateLibrary';
import type { OutlineTemplateSpec } from '@/services/outline/outlineTemplates';
import { emitPresentationChanged } from './locks';

/** Plan 点名的模板 id → 运行时（内置七件 + 已发布的用户模板），求值不通的进 failures。 */
type TemplateRuntimes = Awaited<ReturnType<typeof resolveTemplateRuntimes>>;

interface Proposal {
  path: string;
  kind: PresentationConflictKind;
  entityType: 'canvas' | 'region' | 'card' | 'block';
  entityId: string;
  aspectName: string;
  current: JsonValue;
  proposed: JsonValue;
  aspect?: AspectRow;
  existing: boolean;
}

interface DesiredBlock {
  plan: CardBlockPlan;
  id: string;
  binding?: BindingRow;
  currentNode: PresentationDocNode | null;
  proposedNode: PresentationDocNode;
  contentPath: string;
  presentationPath: string;
  componentDataPath: string | null;
}

interface DesiredCard {
  plan: ClaimPresentationPlan;
  issueId: string;
  id: string;
  regionId: string;
  binding?: BindingRow;
  row?: CardRow;
  blocks: DesiredBlock[];
  currentDocument: ReturnType<typeof reconcilePresentationDocument>;
  currentLayout: JsonValue;
  proposedLayout: JsonValue;
  currentPresentation: JsonValue;
  proposedPresentation: JsonValue;
  migrationPath: string | null;
  lifecyclePath: string | null;
}

interface DesiredRegion {
  issueId: string;
  id: string;
  binding?: BindingRow;
  row?: RegionRow;
  runtime: OutlineTemplateSpec;
  params: JsonObject;
  cards: DesiredCard[];
  currentPresentation: JsonValue;
  proposedPresentation: JsonValue;
  currentLayout: JsonValue;
  proposedLayout: JsonValue;
  slots: RawSlot[];
  lifecyclePath: string | null;
  /** null = Plan 没对本区域的样式表态，这一轮一个字都不动 */
  stylePath: string | null;
  currentStyle: JsonValue;
  proposedStyle: JsonValue;
}

interface RetiredBlock {
  binding: BindingRow;
  node: PresentationDocNode | null;
  paths: string[];
}

interface RetiredCard {
  binding: BindingRow;
  row: CardRow;
  paths: string[];
}

interface RetiredRegion {
  binding: BindingRow;
  row: RegionRow;
  paths: string[];
}

interface RetirementPlan {
  blocks: RetiredBlock[];
  cards: RetiredCard[];
  regions: RetiredRegion[];
  proposals: Proposal[];
}

interface ComponentRow {
  id: string;
  name: string;
  height: number;
  fields_json: string;
  body: string;
}

function warning(code: string, message: string, outlineNodeIds: string[] = []): PresentationWarning {
  return { code, message, outline_node_ids: outlineNodeIds };
}

function resultError(
  code: string,
  message: string,
  path = '$',
  outlineNodeIds: string[] = [],
): PresentationError {
  return { code, path, message, outline_node_ids: outlineNodeIds };
}

function emptyResult(
  request: PresentOutlineRequest,
  status: PresentationApplyResult['status'],
  presentationVersion: number | null,
  errors: PresentationError[] = [],
  warnings: PresentationWarning[] = [],
): PresentationApplyResult {
  return {
    schema_version: PRESENTATION_SCHEMA_VERSION,
    plan_id: request.plan.plan_id,
    topic_id: request.topic_id,
    outline_version: request.plan.outline_version,
    presentation_version: presentationVersion,
    status,
    conflicts: [],
    created: [],
    updated: [],
    preserved: [],
    removed: [],
    skipped: [],
    errors,
    warnings,
  };
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function item(
  entityType: PresentationApplyItem['entity_type'],
  entityId: string,
  outlineNodeIds: string[],
  reason: string,
): PresentationApplyItem {
  return { entity_type: entityType, entity_id: entityId, outline_node_ids: outlineNodeIds, reason };
}

async function refreshLoadedPresentationScope(projectId: string): Promise<void> {
  const scope = { kind: 'project', id: projectId } as const;
  const key = scopeKey(scope);
  const cardStore = useCanvasCardStore.getState();
  if (cardStore.loadedScopeKey === key) {
    await cardStore.loadCards(scope).catch(() => undefined);
  }
  const regionStore = useCanvasRegionStore.getState();
  if (regionStore.loadedScopeKey === key) {
    await regionStore.loadRegions(scope).catch(() => undefined);
  }
}

function targetPath(kind: 'region' | 'card' | 'block', sourceId: string, aspect: string): string {
  return `${kind}s.${sourceId}.${aspect}`;
}

/** 画布级只有一份，没有 sourceId 可拼——路径固定成这一条。 */
const CANVAS_STYLE_PATH = 'canvas.style';

/**
 * Plan 里的样式字段有三态：缺省 = 不表态（返回 undefined，全链路都别碰样式）、
 * 显式 null = 清除、引用对象 = 换成这一版预设。
 */
function styleRefValue(
  ref: PresentationAssetRef<'style_preset'> | null | undefined,
): JsonValue | undefined {
  if (ref === undefined) return undefined;
  return ref === null ? null : { kind: ref.kind, id: ref.id, version: ref.version };
}

/** 库里存的样式引用（binding.style_ref_json / canvas_presentations.canvas_style_json）。 */
function storedStyleRef(raw: string | null | undefined): JsonValue {
  if (!raw) return null;
  return parseJson<JsonValue>(raw, null);
}

/** 裁定后的样式值只允许是 null 或 {kind:'style_preset',id,version}——manual_merge 也不例外。 */
function isStyleRefValue(value: JsonValue): boolean {
  if (value === null) return true;
  const object = asObject(value);
  return !!object && object.kind === 'style_preset'
    && typeof object.id === 'string' && typeof object.version === 'number';
}

function bindingSourceIds(binding?: BindingRow): string[] {
  return binding ? parseJson<string[]>(binding.outline_node_ids_json, []) : [];
}

function findBinding(
  bindings: BindingRow[],
  type: BindingRow['entity_type'],
  sourceId?: string,
  parentId?: string,
  blockKey?: string,
): BindingRow | undefined {
  return bindings.find(binding => {
    if (binding.entity_type !== type) return false;
    if (parentId !== undefined && binding.parent_entity_id !== parentId) return false;
    if (blockKey !== undefined && binding.plan_block_key !== blockKey) return false;
    return sourceId === undefined || bindingSourceIds(binding).includes(sourceId);
  });
}

function aspects(snapshot: PresentationSnapshot): Map<string, AspectRow> {
  return new Map(snapshot.aspects.map(row => [aspectKey(row.entity_type, row.entity_id, row.aspect), row]));
}

function collectSlots(slots: RawSlot[], regionId: string, out: Map<string, { regionId: string; slot: RawSlot }>) {
  for (const slot of slots) {
    if (slot.cardId) out.set(slot.cardId, { regionId, slot });
    if (slot.children) collectSlots(slot.children, regionId, out);
  }
}

function currentSlots(snapshot: PresentationSnapshot) {
  const result = new Map<string, { regionId: string; slot: RawSlot }>();
  snapshot.regions.forEach(region => {
    const slots = parseJson<unknown>(region.slots_json, []);
    collectSlots(Array.isArray(slots) ? slots as RawSlot[] : [], region.id, result);
  });
  return result;
}

function buildSlots(
  runtime: DesiredRegion['runtime'],
  cards: DesiredCard[],
  current: RawSlot[],
): RawSlot[] {
  const old = new Map<string, RawSlot>();
  const visit = (slots: RawSlot[]) => slots.forEach(slot => {
    old.set(slot.id, slot);
    if (slot.children) visit(slot.children);
  });
  visit(current);
  const flat = cards.map(card => {
    const before = old.get(card.plan.claim_id);
    return {
      id: card.plan.claim_id,
      label: runtime.labelFrom(card.plan.slot_data),
      data: card.plan.slot_data,
      cardId: card.id,
      ...(before?.cardId === card.id && before.offset ? { offset: before.offset } : {}),
      ...(before?.cardId === card.id && before.reveal ? { reveal: before.reveal } : {}),
      ...(before?.cardId === card.id && before.collapsed !== undefined
        ? { collapsed: before.collapsed } : {}),
      ...(before?.cardId === card.id && before.cell ? { cell: before.cell } : {}),
    } satisfies RawSlot;
  });
  if (runtime.slotModel !== 'tree') return flat;

  const byId = new Map(flat.map(slot => [slot.id, { ...slot, children: [] as RawSlot[] }]));
  const roots: RawSlot[] = [];
  for (const card of cards) {
    const slot = byId.get(card.plan.claim_id)!;
    const parent = card.plan.slot_data.parent_claim_id;
    const parentSlot = typeof parent === 'string' ? byId.get(parent) : undefined;
    if (parentSlot && parentSlot !== slot) parentSlot.children?.push(slot);
    else roots.push(slot);
  }
  return roots;
}

/**
 * 区域行里存的是**插入那一刻的 source 快照**，回头认它是哪个模板只能拿源码比对。用户模板
 * 发布新版本会原地改写源码（v96），老快照因此认不回来——那正好是「这块布局跟库里那版不是
 * 同一个东西」，当成没有模板 id 处理即可。
 */
function currentTemplateId(source: string, userTemplates: CanvasTemplate[]): string | null {
  for (const id of ['general', 'chronology', 'comparison', 'hierarchy', 'matrix', 'process', 'spatial']) {
    if (getBuiltinTemplateRuntime(id)?.source === source) return id;
  }
  return userTemplates.find(template => template.source === source)?.id ?? null;
}

function validatePlanAgainstContext(
  request: PresentOutlineRequest,
  snapshot: PresentationSnapshot,
  outline: OutlineSnapshot,
  catalog: PresentationCatalog,
  templates: TemplateRuntimes,
  checkPresentationVersion = true,
): PresentationError[] {
  const problems: PresentationError[] = [];
  if (request.plan.outline_version !== snapshot.outlineVersion) {
    problems.push(resultError(
      'outline_version_conflict', '大纲版本已变化，请重新读取大纲并生成新方案',
      '$.plan.outline_version',
    ));
  }
  if (request.plan.catalog_version !== catalog.catalog_version) {
    problems.push(resultError(
      'catalog_version_conflict', '模板或组件目录已变化，请重新检查画布',
      '$.plan.catalog_version',
    ));
  }
  const currentPresentationVersion = snapshot.presentation?.version ?? null;
  if (checkPresentationVersion
    && request.plan.base_presentation_version !== currentPresentationVersion) {
    problems.push(resultError(
      'presentation_version_conflict', '画布呈现版本已变化，请重新检查画布',
      '$.plan.base_presentation_version',
    ));
  }

  // 样式预设与模板/组件同一口径：只能引用 Catalog 里精确到版本存在的那些
  problems.push(...validateStylePresetRefs(request.plan, catalog.style_presets)
    .map(problem => resultError(problem.code, problem.message, problem.path)));

  const nodeById = new Map(outline.nodes.map(node => [node.id, node]));
  const suppressedMaterialIds = new Set(
    snapshot.bindings
      .filter(binding => {
        if (binding.entity_type !== 'block') return false;
        if (binding.content_mode === 'suppressed') return true;
        const document = binding.parent_entity_id
          ? snapshot.documents.get(binding.parent_entity_id) : undefined;
        return !!document && !findGeneratedBlocks(document).has(binding.entity_id);
      })
      .flatMap(binding => bindingSourceIds(binding)),
  );
  const coveredMaterialIds = new Set<string>();
  const seenIssues = new Set<string>();
  const seenClaims = new Set<string>();
  const outlineIssues = outline.nodes.filter(node => node.kind === 'issue' && node.parentId === null);
  const plannedIssueIds = new Set(request.plan.issues.map(issue => issue.issue_id));
  for (const issue of outlineIssues) {
    if (!plannedIssueIds.has(issue.id)) {
      problems.push(resultError(
        'missing_issue', `方案缺少当前大纲议题：${issue.text}`,
        '$.plan.issues', [issue.id],
      ));
    }
  }
  for (const [issueIndex, issuePlan] of request.plan.issues.entries()) {
    const issue = nodeById.get(issuePlan.issue_id);
    if (!issue || issue.kind !== 'issue' || issue.parentId !== null) {
      problems.push(resultError(
        'invalid_issue_ref', `议题引用无效：${issuePlan.issue_id}`,
        `$.plan.issues[${issueIndex}].issue_id`, [issuePlan.issue_id],
      ));
      continue;
    }
    if (seenIssues.has(issue.id)) problems.push(resultError(
      'duplicate_issue', `议题重复：${issue.id}`,
      `$.plan.issues[${issueIndex}].issue_id`, [issue.id],
    ));
    seenIssues.add(issue.id);
    const hasRegionBinding = !!findBinding(snapshot.bindings, 'region', issue.id);
    if (!hasRegionBinding && issue.canvasRegionId
      && !snapshot.regions.some(row => row.id === issue.canvasRegionId)) {
      problems.push(resultError(
        'legacy_region_scope_mismatch',
        '大纲映射的旧区域不属于当前主题项目，不能自动接管',
        `$.plan.issues[${issueIndex}].issue_id`, [issue.id],
      ));
    }
    const outlineClaims = outline.nodes.filter(node => node.kind === 'claim' && node.parentId === issue.id);
    const plannedClaimIds = new Set(issuePlan.claims.map(claim => claim.claim_id));
    for (const claim of outlineClaims) {
      if (!plannedClaimIds.has(claim.id)) {
        problems.push(resultError(
          'missing_claim', `方案缺少当前大纲观点：${claim.text}`,
          `$.plan.issues[${issueIndex}].claims`, [claim.id],
        ));
      }
    }
    const template = catalog.templates.find(asset =>
      asset.id === issuePlan.template.asset.id && asset.version === issuePlan.template.asset.version);
    const runtimeFailure = templates.failures.get(issuePlan.template.asset.id);
    if (!template || (!templates.runtimes.has(issuePlan.template.asset.id) && !runtimeFailure)) {
      problems.push(resultError(
        'unknown_template',
        `模板不存在或版本不匹配：${issuePlan.template.asset.id}`
        + '（用户模板发布新版本后版本号会变，请重新 inspect_canvas_presentation 拿最新目录）',
        `$.plan.issues[${issueIndex}].template.asset`, [issue.id],
      ));
    } else if (runtimeFailure) {
      // 模板在目录里，但那段源码现在跑不起来：整份 plan 拒掉，不悄悄换成别的布局
      problems.push(resultError(
        'template_runtime_failed',
        `模板代码求值失败，本次一行都没写：${issuePlan.template.asset.id} — ${runtimeFailure}`,
        `$.plan.issues[${issueIndex}].template.asset`, [issue.id],
      ));
    } else {
      problems.push(...validatePresentationStructure(issuePlan.template.params, template.params_schema)
        .map(problem => resultError(
          'invalid_template_params', problem.message,
          `$.plan.issues[${issueIndex}].template.params${problem.path.slice(1)}`, [issue.id],
        )));
      problems.push(...validateTemplateConstraints(
        template,
        issuePlan.claims,
        `$.plan.issues[${issueIndex}].claims`,
      ).map(problem => resultError(problem.code, problem.message, problem.path, [issue.id])));
    }
    for (const [claimIndex, claimPlan] of issuePlan.claims.entries()) {
      const claim = nodeById.get(claimPlan.claim_id);
      if (!claim || claim.kind !== 'claim' || claim.parentId !== issue.id) {
        problems.push(resultError(
          'invalid_claim_ref', `观点引用无效：${claimPlan.claim_id}`,
          `$.plan.issues[${issueIndex}].claims[${claimIndex}].claim_id`, [claimPlan.claim_id],
        ));
        continue;
      }
      if (seenClaims.has(claim.id)) problems.push(resultError(
        'duplicate_claim', `观点重复：${claim.id}`,
        `$.plan.issues[${issueIndex}].claims[${claimIndex}].claim_id`, [claim.id],
      ));
      seenClaims.add(claim.id);
      const hasCardBinding = !!findBinding(snapshot.bindings, 'card', claim.id);
      if (!hasCardBinding && claim.canvasCardId
        && !snapshot.cards.some(row => row.id === claim.canvasCardId)) {
        problems.push(resultError(
          'legacy_card_scope_mismatch',
          '大纲映射的旧卡片不属于当前主题项目，不能自动接管',
          `$.plan.issues[${issueIndex}].claims[${claimIndex}].claim_id`, [claim.id],
        ));
      }
      if (template) {
        problems.push(...validatePresentationStructure(claimPlan.slot_data, template.slot_data_schema)
          .map(problem => resultError(
            'invalid_slot_data', problem.message,
            `$.plan.issues[${issueIndex}].claims[${claimIndex}].slot_data${problem.path.slice(1)}`,
            [claim.id],
          )));
      }
      const keys = new Set<string>();
      for (const [blockIndex, block] of claimPlan.blocks.entries()) {
        if (keys.has(block.key)) problems.push(resultError(
          'duplicate_block_key', `内容块 key 重复：${block.key}`,
          `$.plan.issues[${issueIndex}].claims[${claimIndex}].blocks[${blockIndex}].key`,
          [claim.id],
        ));
        keys.add(block.key);
        for (const sourceId of block.outline_node_ids) {
          const source = nodeById.get(sourceId);
          if (!source || (source.id !== claim.id
            && (source.kind !== 'material' || source.parentId !== claim.id))) {
            problems.push(resultError(
              'invalid_block_source',
              `内容块 ${block.key} 引用了不存在或不属于当前观点的节点`,
              `$.plan.issues[${issueIndex}].claims[${claimIndex}].blocks[${blockIndex}].outline_node_ids`,
              [sourceId],
            ));
          } else if (source.kind === 'material') {
            coveredMaterialIds.add(source.id);
          }
        }
        if (block.type === 'component') {
          const component = catalog.components.find(asset =>
            asset.id === block.component.id && asset.version === block.component.version);
          if (!component) {
            problems.push(resultError(
              'unknown_component', `组件不存在或版本不匹配：${block.component.id}`,
              `$.plan.issues[${issueIndex}].claims[${claimIndex}].blocks[${blockIndex}].component`,
              [claim.id],
            ));
          } else {
            const dataPath = `$.plan.issues[${issueIndex}].claims[${claimIndex}].blocks[${blockIndex}].data`;
            const structureProblems = validatePresentationStructure(block.data, component.input_schema);
            problems.push(...structureProblems
              .map(problem => resultError(
                'invalid_component_data', problem.message,
                `${dataPath}${problem.path.slice(1)}`,
                [claim.id],
              )));
            if (!structureProblems.length) {
              problems.push(...validateComponentConstraints(component, block.data, dataPath)
                .map(problem => resultError(
                  problem.code, problem.message, problem.path, [claim.id],
                )));
            }
          }
        }
      }
    }
  }
  for (const material of outline.nodes.filter(node => node.kind === 'material')) {
    if (!coveredMaterialIds.has(material.id) && !suppressedMaterialIds.has(material.id)) {
      problems.push(resultError(
        'uncovered_material',
        `材料未被任何内容块呈现：${material.text}`,
        '$.plan.issues',
        [material.id],
      ));
    }
  }
  return problems;
}

function proposal(
  proposals: Proposal[],
  aspectMap: Map<string, AspectRow>,
  input: Omit<Proposal, 'aspect'>,
) {
  proposals.push({
    ...input,
    aspect: aspectMap.get(aspectKey(input.entityType, input.entityId, input.aspectName)),
  });
}

function resolvePolicy(
  conflicts: PresentationConflict[],
  request: PresentOutlineRequest,
): { unresolved: PresentationConflict[]; decisions: Map<string, ConflictResolution>; error?: string } {
  const byId = new Map(conflicts.map(conflict => [conflict.conflict_id, conflict]));
  const decisions = new Map<string, ConflictResolution>();
  for (const resolution of request.policy.conflict_resolutions) {
    const conflict = byId.get(resolution.conflict_id);
    if (!conflict) return { unresolved: [], decisions, error: `裁定已过期或不属于当前方案：${resolution.conflict_id}` };
    decisions.set(conflict.target_path, resolution);
  }
  const authorized = new Set(request.policy.preauthorized_overwrites.map(row => row.target_path));
  const unresolved = conflicts.filter(conflict => {
    if (decisions.has(conflict.target_path)) return false;
    // 显式锁不可被预授权覆盖，只能由用户逐条裁定
    if (conflict.conflict_kind === 'locked') return true;
    return !authorized.has(conflict.target_path);
  });
  return { unresolved, decisions };
}

function decisionValue(
  path: string,
  current: JsonValue,
  proposed: JsonValue,
  decisions: Map<string, ConflictResolution>,
): { keep: boolean; value: JsonValue } {
  const decision = decisions.get(path);
  if (!decision || decision.resolution === 'accept_ai') return { keep: false, value: proposed };
  if (decision.resolution === 'keep_user') return { keep: true, value: current };
  return { keep: false, value: decision.merged_value! };
}

function aspectStatements(
  snapshot: PresentationSnapshot,
  entityType: Proposal['entityType'],
  entityId: string,
  aspectName: string,
  value: JsonValue,
  now: number,
): BatchStatement[] {
  const existing = snapshot.aspects.find(row =>
    row.entity_type === entityType && row.entity_id === entityId && row.aspect === aspectName);
  const hash = presentationHash(value);
  const json = JSON.stringify(value);
  if (!existing) {
    return [{
      sql: `INSERT INTO canvas_presentation_aspects
        (entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at)
        VALUES (?, ?, ?, 0, ?, ?, ?)`,
      params: [entityType, entityId, aspectName, hash, json, now],
      expected_rows: 1,
    }];
  }
  return [{
    sql: `UPDATE canvas_presentation_aspects
      SET last_ai_hash = ?, last_ai_value_json = ?, updated_at = ?
      WHERE entity_type = ? AND entity_id = ? AND aspect = ?
        AND locked = ? AND last_ai_hash IS ? AND last_ai_value_json IS ?`,
    params: [
      hash, json, now, entityType, entityId, aspectName,
      existing.locked, existing.last_ai_hash, existing.last_ai_value_json,
    ],
    expected_rows: 1,
  }];
}

function lifecycleAspectStatements(
  snapshot: PresentationSnapshot,
  entityType: 'region' | 'card',
  entityId: string,
  value: 'deleted' | 'present',
  locked: boolean,
  now: number,
): BatchStatement[] {
  const existing = snapshot.aspects.find(row =>
    row.entity_type === entityType && row.entity_id === entityId && row.aspect === 'lifecycle');
  const hash = presentationHash(value);
  const json = JSON.stringify(value);
  if (!existing) {
    return [{
      sql: `INSERT INTO canvas_presentation_aspects
        (entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at)
        VALUES (?, ?, 'lifecycle', ?, ?, ?, ?)`,
      params: [entityType, entityId, locked ? 1 : 0, hash, json, now],
      expected_rows: 1,
    }];
  }
  return [{
    sql: `UPDATE canvas_presentation_aspects
      SET locked = ?, last_ai_hash = ?, last_ai_value_json = ?, updated_at = ?
      WHERE entity_type = ? AND entity_id = ? AND aspect = 'lifecycle'
        AND locked = ? AND last_ai_hash IS ? AND last_ai_value_json IS ?`,
    params: [
      locked ? 1 : 0, hash, json, now, entityType, entityId,
      existing.locked, existing.last_ai_hash, existing.last_ai_value_json,
    ],
    expected_rows: 1,
  }];
}

function bindingStatement(
  binding: BindingRow | undefined,
  values: {
    topicId: string;
    entityType: BindingRow['entity_type'];
    entityId: string;
    parentId: string | null;
    outlineIds: string[];
    blockKey: string | null;
    contentMode: BindingRow['content_mode'];
    outlineVersion: number;
    /** 缺省 = Plan 没对样式表态，这一列原样留着；给了值才写（null 即清除覆盖） */
    styleRef?: JsonValue;
  },
  now: number,
): BatchStatement {
  const styleJson = values.styleRef === null ? null : JSON.stringify(values.styleRef);
  if (!binding) {
    return {
      sql: `INSERT INTO canvas_presentation_bindings
        (topic_id, entity_type, entity_id, parent_entity_id, outline_node_ids_json,
         plan_block_key, content_mode, style_ref_json, last_outline_version, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        values.topicId, values.entityType, values.entityId, values.parentId,
        JSON.stringify(values.outlineIds), values.blockKey, values.contentMode,
        values.styleRef === undefined ? null : styleJson,
        values.outlineVersion, now, now,
      ],
      expected_rows: 1,
    };
  }
  if (values.styleRef !== undefined) {
    return {
      sql: `UPDATE canvas_presentation_bindings
        SET parent_entity_id = ?, outline_node_ids_json = ?, plan_block_key = ?,
            content_mode = ?, style_ref_json = ?, last_outline_version = ?, updated_at = ?
        WHERE entity_type = ? AND entity_id = ? AND topic_id = ?`,
      params: [
        values.parentId, JSON.stringify(values.outlineIds), values.blockKey,
        values.contentMode, styleJson, values.outlineVersion, now,
        values.entityType, values.entityId, values.topicId,
      ],
      expected_rows: 1,
    };
  }
  return {
    sql: `UPDATE canvas_presentation_bindings
      SET parent_entity_id = ?, outline_node_ids_json = ?, plan_block_key = ?,
          content_mode = ?, last_outline_version = ?, updated_at = ?
      WHERE entity_type = ? AND entity_id = ? AND topic_id = ?`,
    params: [
      values.parentId, JSON.stringify(values.outlineIds), values.blockKey,
      values.contentMode, values.outlineVersion, now,
      values.entityType, values.entityId, values.topicId,
    ],
    expected_rows: 1,
  };
}

function removeManagementStatements(binding: BindingRow): BatchStatement[] {
  return [
    {
      sql: 'DELETE FROM canvas_presentation_aspects WHERE entity_type = ? AND entity_id = ?',
      params: [binding.entity_type, binding.entity_id],
    },
    {
      sql: `DELETE FROM canvas_presentation_bindings
        WHERE topic_id = ? AND entity_type = ? AND entity_id = ?`,
      params: [binding.topic_id, binding.entity_type, binding.entity_id],
      expected_rows: 1,
    },
  ];
}

function asObject(value: JsonValue): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function composeFinalBlockNode(
  planned: PresentationDocNode,
  content: JsonValue,
  presentation: JsonValue,
  componentData: JsonValue | null,
): PresentationDocNode | null {
  const contentObject = asObject(content);
  const presentationObject = asObject(presentation);
  if (!contentObject || typeof contentObject.type !== 'string'
    || !presentationObject || typeof presentationObject.type !== 'string') return null;
  const node = attachPlanMetadata(contentObject as unknown as PresentationDocNode, planned);
  const type = presentationObject.type;
  node.type = ({
    paragraph: 'paragraph',
    heading2: 'heading',
    heading3: 'heading',
    bullet_list: 'bulletList',
    ordered_list: 'orderedList',
    task_list: 'taskList',
    blockquote: 'blockquote',
    table: 'table',
    divider: 'horizontalRule',
    component: 'compBlock',
  } as Record<string, string>)[type] ?? type;
  if (type === 'heading2' || type === 'heading3') {
    node.attrs = { ...(node.attrs ?? {}), level: type === 'heading2' ? 2 : 3 };
  } else if (node.attrs) {
    delete node.attrs.level;
  }
  const component = asObject(presentationObject.component ?? null);
  if (component && typeof component.id === 'string' && typeof component.version === 'number') {
    node.attrs = {
      ...(node.attrs ?? {}),
      presentationComponentId: component.id,
      presentationComponentVersion: component.version,
    };
  } else if (node.attrs) {
    delete node.attrs.presentationComponentId;
    delete node.attrs.presentationComponentVersion;
  }
  if (componentData !== null) {
    const data = asObject(componentData);
    if (!data) return null;
    return withComponentData(node, data);
  }
  return node;
}

function slotsWithAllowedCards(
  slots: RawSlot[],
  managed: Set<string>,
  allowed: Set<string>,
): RawSlot[] {
  return slots.flatMap(slot => {
    const children = slot.children
      ? slotsWithAllowedCards(slot.children, managed, allowed) : undefined;
    if (slot.cardId && managed.has(slot.cardId) && !allowed.has(slot.cardId)) return children ?? [];
    return [{ ...slot, ...(children ? { children } : {}) }];
  });
}

function unmanagedSlots(slots: RawSlot[], managed: Set<string>): RawSlot[] {
  return slots.flatMap(slot => {
    const children = slot.children ? unmanagedSlots(slot.children, managed) : undefined;
    if (slot.cardId && managed.has(slot.cardId)) return children ?? [];
    return [{ ...slot, ...(children ? { children } : {}) }];
  });
}

function attachPlanMetadata(node: PresentationDocNode, planned: PresentationDocNode): PresentationDocNode {
  return {
    ...node,
    attrs: {
      ...(node.attrs ?? {}),
      presentationBlockId: planned.attrs?.presentationBlockId,
      presentationBlockKey: planned.attrs?.presentationBlockKey,
      outlineNodeIds: planned.attrs?.outlineNodeIds,
      ...(planned.attrs?.presentationComponentId
        ? {
            presentationComponentId: planned.attrs.presentationComponentId,
            presentationComponentVersion: planned.attrs.presentationComponentVersion,
          }
        : {}),
    },
  };
}

async function buildDesired(
  request: PresentOutlineRequest,
  snapshot: PresentationSnapshot,
  outline: OutlineSnapshot,
  components: Map<string, ComponentSnapshot>,
  templates: TemplateRuntimes,
  userTemplates: CanvasTemplate[],
): Promise<{ regions: DesiredRegion[]; proposals: Proposal[] }> {
  const regions: DesiredRegion[] = [];
  const proposals: Proposal[] = [];
  const aspectMap = aspects(snapshot);
  const regionRows = new Map(snapshot.regions.map(row => [row.id, row]));
  const cardRows = new Map(snapshot.cards.map(row => [row.id, row]));
  const slotByCard = currentSlots(snapshot);
  const nodeById = new Map(outline.nodes.map(node => [node.id, node]));

  for (const issuePlan of request.plan.issues) {
    const issue = nodeById.get(issuePlan.issue_id)!;
    const regionBinding = findBinding(snapshot.bindings, 'region', issue.id);
    const regionId = regionBinding?.entity_id
      ?? (issue.canvasRegionId && regionRows.has(issue.canvasRegionId) ? issue.canvasRegionId : null)
      ?? stablePresentationId('region', request.topic_id, issue.id);
    const regionRow = regionRows.get(regionId);
    const runtime = templates.runtimes.get(issuePlan.template.asset.id)!;
    const currentRegionSlots = regionRow
      ? parseJson<RawSlot[]>(regionRow.slots_json, []) : [];
    const cards: DesiredCard[] = [];

    for (const claimPlan of issuePlan.claims) {
      const claim = nodeById.get(claimPlan.claim_id)!;
      const cardBinding = findBinding(snapshot.bindings, 'card', claim.id);
      const cardId = cardBinding?.entity_id
        ?? (claim.canvasCardId && cardRows.has(claim.canvasCardId) ? claim.canvasCardId : null)
        ?? stablePresentationId('card', request.topic_id, claim.id);
      const row = cardRows.get(cardId);
      const legacyExpected = buildClaimDocJson(
        claim,
        outline.nodes.filter(node => node.kind === 'material' && node.parentId === claim.id),
      );
      const legacyMapped = !cardBinding && !!row && claim.canvasCardId === cardId;
      const legacyModified = legacyMapped && row.doc_json !== legacyExpected;
      const currentDocument = legacyMapped
        ? reconcilePresentationDocument({ type: 'doc', content: [{ type: 'paragraph' }] }, [])
        : snapshot.documents.get(cardId)
        ?? reconcilePresentationDocument({ type: 'doc', content: [{ type: 'paragraph' }] }, []);
      const currentBlocks = findGeneratedBlocks(currentDocument);
      const blocks: DesiredBlock[] = claimPlan.blocks.map(blockPlan => {
        const blockBinding = findBinding(snapshot.bindings, 'block', undefined, cardId, blockPlan.key);
        const blockId = blockBinding?.entity_id
          ?? stablePresentationId('block', request.topic_id, claim.id, blockPlan.key);
        const currentNode = currentBlocks.get(blockId) ?? null;
        const component = blockPlan.type === 'component' ? components.get(blockPlan.component.id) ?? null : null;
        const proposedNode = cardBlockToDocNode(blockPlan, blockId, component);
        return {
          plan: blockPlan,
          id: blockId,
          binding: blockBinding,
          currentNode,
          proposedNode,
          contentPath: targetPath('block', `${claim.id}.${blockPlan.key}`, 'content'),
          presentationPath: targetPath('block', `${claim.id}.${blockPlan.key}`, 'presentation'),
          componentDataPath: blockPlan.type === 'component'
            ? targetPath('block', `${claim.id}.${blockPlan.key}`, 'component_data') : null,
        };
      });
      const currentSlot = slotByCard.get(cardId);
      const currentLayout = {
        x: row?.x ?? 0,
        y: row?.y ?? 0,
        collapsed: row?.collapsed === 1,
        region_id: currentSlot?.regionId ?? null,
        slot_data: currentSlot?.slot.data ?? {},
        offset: currentSlot?.slot.offset ?? null,
        reveal: currentSlot?.slot.reveal ?? null,
      } as JsonValue;
      const proposedLayout = {
        x: row?.x ?? 0,
        y: row?.y ?? 0,
        collapsed: row?.collapsed === 1,
        region_id: regionId,
        slot_data: claimPlan.slot_data,
        offset: currentSlot?.slot.cardId === cardId ? currentSlot.slot.offset ?? null : null,
        reveal: currentSlot?.slot.cardId === cardId ? currentSlot.slot.reveal ?? null : null,
      } as JsonValue;
      const currentCardPresentation = row ? cardPresentationSummary(row.doc_json) : [];
      const proposedCardPresentation = cardPresentationSummary(JSON.stringify({
        type: 'doc', content: blocks.map(block => block.proposedNode),
      }));
      cards.push({
        plan: claimPlan,
        issueId: issue.id,
        id: cardId,
        regionId,
        binding: cardBinding,
        row,
        blocks,
        currentDocument,
        currentLayout,
        proposedLayout,
        currentPresentation: currentCardPresentation,
        proposedPresentation: proposedCardPresentation,
        migrationPath: legacyModified
          ? targetPath('card', claim.id, 'migration') : null,
        lifecyclePath: cardBinding && !row
          ? targetPath('card', claim.id, 'lifecycle') : null,
      });

      if (legacyModified) {
        proposals.push({
          path: targetPath('card', claim.id, 'migration'),
          kind: 'content', entityType: 'card', entityId: cardId,
          aspectName: 'migration', current: 'legacy_modified', proposed: 'adopt', existing: true,
        });
      }
      if (cardBinding && !row) {
        proposal(proposals, aspectMap, {
          path: targetPath('card', claim.id, 'lifecycle'),
          kind: 'content', entityType: 'card', entityId: cardId,
          aspectName: 'lifecycle', current: 'deleted', proposed: 'recreate', existing: true,
        });
      }

      if (row) {
        proposal(proposals, aspectMap, {
          path: targetPath('card', claim.id, 'title'),
          kind: 'content',
          entityType: 'card', entityId: cardId, aspectName: 'title',
          current: row.title, proposed: claim.text, existing: true,
        });
        if (regionRow) {
          proposal(proposals, aspectMap, {
            path: targetPath('card', claim.id, 'layout'),
            kind: 'layout',
            entityType: 'card', entityId: cardId, aspectName: 'layout',
            current: currentLayout, proposed: proposedLayout, existing: true,
          });
        }
        if (cardBinding) {
          proposal(proposals, aspectMap, {
            path: targetPath('card', claim.id, 'presentation'),
            kind: 'presentation',
            entityType: 'card', entityId: cardId, aspectName: 'presentation',
            current: currentCardPresentation, proposed: proposedCardPresentation, existing: true,
          });
        }
      }
      for (const block of blocks) {
        if (!block.binding) continue;
        proposal(proposals, aspectMap, {
          path: block.contentPath, kind: 'content',
          entityType: 'block', entityId: block.id, aspectName: 'content',
          current: blockContentValue(block.currentNode),
          proposed: blockContentValue(block.proposedNode), existing: true,
        });
        proposal(proposals, aspectMap, {
          path: block.presentationPath, kind: 'presentation',
          entityType: 'block', entityId: block.id, aspectName: 'presentation',
          current: blockPresentationValue(block.currentNode),
          proposed: blockPresentationValue(block.proposedNode), existing: true,
        });
        if (block.componentDataPath) {
          proposal(proposals, aspectMap, {
            path: block.componentDataPath, kind: 'component_data',
            entityType: 'block', entityId: block.id, aspectName: 'component_data',
            current: block.currentNode ? blockComponentData(block.currentNode) ?? {} : null,
            proposed: blockComponentData(block.proposedNode) ?? {}, existing: true,
          });
        }
      }
    }

    const slots = buildSlots(runtime, cards, currentRegionSlots);
    const currentPresentation = regionRow ? {
      name: regionRow.name,
      template: currentTemplateId(regionRow.source, userTemplates),
      params: parseJson<JsonObject>(regionRow.params_json, {}),
    } as unknown as JsonValue : null;
    const proposedPresentation = {
      name: issue.text,
      template: issuePlan.template.asset.id,
      params: issuePlan.template.params,
    } as unknown as JsonValue;
    const currentLayout = regionRow ? {
      x: regionRow.x, y: regionRow.y,
      slots: currentRegionSlots,
      rows: regionRow.rows, cols: regionRow.cols,
    } as unknown as JsonValue : null;
    const proposedLayout = {
      x: regionRow?.x ?? 0,
      y: regionRow?.y ?? 0,
      slots,
      rows: regionRow?.rows ?? 1,
      cols: regionRow?.cols ?? 1,
    } as unknown as JsonValue;
    const proposedStyle = styleRefValue(issuePlan.style);
    const currentStyle = storedStyleRef(regionBinding?.style_ref_json);
    const desired: DesiredRegion = {
      issueId: issue.id,
      id: regionId,
      binding: regionBinding,
      row: regionRow,
      runtime,
      params: issuePlan.template.params,
      cards,
      currentPresentation,
      proposedPresentation,
      currentLayout,
      proposedLayout,
      slots,
      lifecyclePath: regionBinding && !regionRow
        ? targetPath('region', issue.id, 'lifecycle') : null,
      stylePath: proposedStyle === undefined
        ? null : targetPath('region', issue.id, 'style'),
      currentStyle,
      proposedStyle: proposedStyle ?? null,
    };
    regions.push(desired);
    if (desired.stylePath) {
      proposal(proposals, aspectMap, {
        path: desired.stylePath, kind: 'style',
        entityType: 'region', entityId: regionId, aspectName: 'style',
        current: currentStyle, proposed: desired.proposedStyle,
        // 已经有样式却没有 AI 基线，说明这层覆盖不是 AI 写的，动它得先问过用户
        existing: currentStyle !== null,
      });
    }
    if (regionBinding && !regionRow) {
      proposal(proposals, aspectMap, {
        path: targetPath('region', issue.id, 'lifecycle'),
        kind: 'presentation', entityType: 'region', entityId: regionId,
        aspectName: 'lifecycle', current: 'deleted', proposed: 'recreate', existing: true,
      });
    }
    if (regionRow) {
      proposal(proposals, aspectMap, {
        path: targetPath('region', issue.id, 'presentation'),
        kind: 'presentation',
        entityType: 'region', entityId: regionId, aspectName: 'presentation',
        current: currentPresentation, proposed: proposedPresentation, existing: true,
      });
      proposal(proposals, aspectMap, {
        path: targetPath('region', issue.id, 'layout'),
        kind: 'layout',
        entityType: 'region', entityId: regionId, aspectName: 'layout',
        current: currentLayout, proposed: proposedLayout, existing: true,
      });
    }
  }
  return { regions, proposals };
}

function componentSnapshots(rows: ComponentRow[]): Map<string, ComponentSnapshot> {
  return new Map(rows.map(row => [row.id, {
    id: row.id,
    name: row.name,
    height: row.height,
    fields: parseJson<unknown[]>(row.fields_json, []),
    body: row.body,
  }]));
}

function buildRetirementPlan(
  snapshot: PresentationSnapshot,
  desired: DesiredRegion[],
  userTemplates: CanvasTemplate[],
): RetirementPlan {
  const proposals: Proposal[] = [];
  const aspectMap = aspects(snapshot);
  const desiredRegionIds = new Set(desired.map(region => region.id));
  const desiredCards = desired.flatMap(region => region.cards);
  const desiredCardIds = new Set(desiredCards.map(card => card.id));
  const desiredBlockIds = new Set(desiredCards.flatMap(card => card.blocks.map(block => block.id)));
  const cardRows = new Map(snapshot.cards.map(row => [row.id, row]));
  const regionRows = new Map(snapshot.regions.map(row => [row.id, row]));
  const slotByCard = currentSlots(snapshot);
  const blocks: RetiredBlock[] = [];
  const cards: RetiredCard[] = [];
  const regions: RetiredRegion[] = [];

  for (const binding of snapshot.bindings.filter(row =>
    row.entity_type === 'block' && !desiredBlockIds.has(row.entity_id))) {
    const sourceId = bindingSourceIds(binding)[0] ?? binding.entity_id;
    const sourcePath = `blocks.${sourceId}.${binding.plan_block_key ?? binding.entity_id}`;
    const document = binding.parent_entity_id
      ? snapshot.documents.get(binding.parent_entity_id) : undefined;
    const node = document ? findGeneratedBlocks(document).get(binding.entity_id) ?? null : null;
    const paths = [`${sourcePath}.content`, `${sourcePath}.presentation`];
    proposal(proposals, aspectMap, {
      path: paths[0], kind: 'content', entityType: 'block', entityId: binding.entity_id,
      aspectName: 'content', current: blockContentValue(node), proposed: null, existing: true,
    });
    proposal(proposals, aspectMap, {
      path: paths[1], kind: 'presentation', entityType: 'block', entityId: binding.entity_id,
      aspectName: 'presentation', current: blockPresentationValue(node), proposed: null, existing: true,
    });
    const componentData = node ? blockComponentData(node) : null;
    if (componentData || aspectMap.has(aspectKey('block', binding.entity_id, 'component_data'))) {
      paths.push(`${sourcePath}.component_data`);
      proposal(proposals, aspectMap, {
        path: paths[2], kind: 'component_data', entityType: 'block', entityId: binding.entity_id,
        aspectName: 'component_data', current: componentData, proposed: null, existing: true,
      });
    }
    if (!node && binding.content_mode === 'suppressed') {
      paths.push(`${sourcePath}.lifecycle`);
      proposals.push({
        path: paths[paths.length - 1], kind: 'content', entityType: 'block', entityId: binding.entity_id,
        aspectName: 'lifecycle', current: 'suppressed', proposed: 'remove', existing: true,
      });
    }
    blocks.push({ binding, node, paths });
  }

  for (const binding of snapshot.bindings.filter(row =>
    row.entity_type === 'card' && !desiredCardIds.has(row.entity_id))) {
    const row = cardRows.get(binding.entity_id);
    if (!row) continue;
    const claimId = bindingSourceIds(binding)[0] ?? binding.entity_id;
    const slot = slotByCard.get(row.id);
    const layout = {
      x: row.x, y: row.y, collapsed: row.collapsed === 1,
      region_id: slot?.regionId ?? null,
      slot_data: slot?.slot.data ?? {}, offset: slot?.slot.offset ?? null,
      reveal: slot?.slot.reveal ?? null,
    } as unknown as JsonValue;
    const paths = [
      targetPath('card', claimId, 'title'),
      targetPath('card', claimId, 'layout'),
      targetPath('card', claimId, 'presentation'),
    ];
    proposal(proposals, aspectMap, {
      path: paths[0], kind: 'content', entityType: 'card', entityId: row.id,
      aspectName: 'title', current: row.title, proposed: null, existing: true,
    });
    proposal(proposals, aspectMap, {
      path: paths[1], kind: 'layout', entityType: 'card', entityId: row.id,
      aspectName: 'layout', current: layout, proposed: null, existing: true,
    });
    proposal(proposals, aspectMap, {
      path: paths[2], kind: 'presentation', entityType: 'card', entityId: row.id,
      aspectName: 'presentation', current: cardPresentationSummary(row.doc_json), proposed: null, existing: true,
    });
    const document = snapshot.documents.get(row.id);
    const userBlocks = document ? countUserBlocks(document) : 0;
    if (userBlocks > 0) {
      paths.push(targetPath('card', claimId, 'user_content'));
      proposals.push({
        path: paths[paths.length - 1], kind: 'content', entityType: 'card', entityId: row.id,
        aspectName: 'user_content', current: userBlocks, proposed: 0, existing: true,
      });
    }
    cards.push({ binding, row, paths });
  }

  for (const binding of snapshot.bindings.filter(row =>
    row.entity_type === 'region' && !desiredRegionIds.has(row.entity_id))) {
    const row = regionRows.get(binding.entity_id);
    if (!row) continue;
    const issueId = bindingSourceIds(binding)[0] ?? binding.entity_id;
    const presentation = {
      name: row.name,
      template: currentTemplateId(row.source, userTemplates),
      params: parseJson<JsonObject>(row.params_json, {}),
    } as unknown as JsonValue;
    const layout = {
      x: row.x, y: row.y, slots: parseJson<RawSlot[]>(row.slots_json, []),
      rows: row.rows, cols: row.cols,
    } as unknown as JsonValue;
    const paths = [
      targetPath('region', issueId, 'presentation'),
      targetPath('region', issueId, 'layout'),
    ];
    proposal(proposals, aspectMap, {
      path: paths[0], kind: 'presentation', entityType: 'region', entityId: row.id,
      aspectName: 'presentation', current: presentation, proposed: null, existing: true,
    });
    proposal(proposals, aspectMap, {
      path: paths[1], kind: 'layout', entityType: 'region', entityId: row.id,
      aspectName: 'layout', current: layout, proposed: null, existing: true,
    });
    regions.push({ binding, row, paths });
  }
  return { blocks, cards, regions, proposals };
}

/**
 * 画布级样式：受管理状态挂在 ('canvas', topic_id, 'style') 上——它没有绑定行，
 * 当前值直接读 canvas_presentations.canvas_style_json。Plan 缺省就返回 null，一个字不动。
 */
function buildCanvasStyleProposal(
  request: PresentOutlineRequest,
  snapshot: PresentationSnapshot,
): Proposal | null {
  const proposed = styleRefValue(request.plan.canvas_style);
  if (proposed === undefined) return null;
  const current = storedStyleRef(snapshot.presentation?.canvas_style_json);
  return {
    path: CANVAS_STYLE_PATH,
    kind: 'style',
    entityType: 'canvas',
    entityId: request.topic_id,
    aspectName: 'style',
    current,
    proposed,
    aspect: aspects(snapshot).get(aspectKey('canvas', request.topic_id, 'style')),
    existing: current !== null,
  };
}

export async function applyOutlinePresentation(
  value: unknown,
): Promise<PresentationApplyResult> {
  const structural = validatePresentOutlineRequest(value);
  if (!structural.valid || !structural.value) {
    const fallback = value as Partial<PresentOutlineRequest>;
    const request: PresentOutlineRequest = {
      schema_version: PRESENTATION_SCHEMA_VERSION,
      topic_id: typeof fallback.topic_id === 'string' ? fallback.topic_id : '',
      note: typeof fallback.note === 'string' ? fallback.note : '',
      plan: (fallback.plan ?? {
        schema_version: 1, plan_id: '', topic_id: '', outline_version: 0,
        base_presentation_version: null, catalog_version: 0, issues: [],
      }) as PresentationPlan,
      policy: fallback.policy ?? { preauthorized_overwrites: [], conflict_resolutions: [] },
    };
    return emptyResult(
      request,
      'rejected',
      null,
      structural.issues.map(problem => resultError(
        problem.code, problem.message, problem.path,
      )),
    );
  }
  const request = structural.value;
  const db = await getDb();
  const [loaded, context, outlineTree, componentRows, topicRows, bookRows] = await Promise.all([
    loadPresentationSnapshot(request.topic_id, db),
    readCanvasPresentationContext(),
    readOutlineTree(db, request.topic_id),
    db.select<ComponentRow[]>('SELECT id, name, height, fields_json, body FROM canvas_components'),
    db.select<Array<{ name: string }>>('SELECT name FROM topics WHERE id = ?', [request.topic_id]),
    db.select<Array<{ id: string }>>('SELECT id FROM books WHERE topic_id = ?', [request.topic_id]),
  ]);

  // 应用之前先兜底清扫：上一次 present_outline 半途失败、或大纲被整份重写过，都会在三表里
  // 留下指向不存在节点的绑定。清理语句排在这一批的最前面，内存里的快照也同步剔掉这些行——
  // 拿孤儿去做 diff 和冲突判断，只会把用户根本看不见的东西算成冲突。
  const cleanup = planPresentationCleanup(
    loaded.bindings,
    new Set(outlineTree.snapshot.nodes.map(node => node.id)),
  );
  const orphanKeys = new Set(cleanup.removed.map(row => `${row.entityType}:${row.entityId}`));
  const snapshot: PresentationSnapshot = orphanKeys.size === 0 ? loaded : {
    ...loaded,
    bindings: loaded.bindings.filter(row => !orphanKeys.has(`${row.entity_type}:${row.entity_id}`)),
    aspects: loaded.aspects.filter(row => !orphanKeys.has(`${row.entity_type}:${row.entity_id}`)),
  };

  // 模板运行时要先解析出来：用户模板的源码得在沙箱里求一次值，跑不通的整份 plan 就拒了
  const { catalog, templates: userTemplates } = context;
  const templateRuntimes = await resolveTemplateRuntimes(
    request.plan.issues.map(issuePlan => issuePlan.template.asset.id),
    userTemplates,
  );

  const contextErrors = validatePlanAgainstContext(
    request, snapshot, outlineTree.snapshot, catalog, templateRuntimes, false,
  );
  if (contextErrors.length) {
    return emptyResult(request, 'rejected', snapshot.presentation?.version ?? null, contextErrors);
  }

  const planHash = presentationHash(request.plan as unknown as JsonValue);
  if (snapshot.presentation?.last_plan_id === request.plan.plan_id) {
    const replayErrors: PresentationError[] = [];
    if (snapshot.presentation.last_plan_hash !== planHash) {
      replayErrors.push(resultError(
        'plan_id_reused', '同一个 plan_id 已用于不同方案内容，请生成新的 plan_id',
        '$.plan.plan_id',
      ));
    }
    if (snapshot.presentation.outline_version !== request.plan.outline_version) {
      replayErrors.push(resultError(
        'replay_outline_version_mismatch', '该方案成功应用时的大纲版本与当前请求不一致',
        '$.plan.outline_version',
      ));
    }
    if (snapshot.presentation.catalog_version !== request.plan.catalog_version) {
      replayErrors.push(resultError(
        'replay_catalog_version_mismatch', '该方案成功应用时的 Catalog 版本与当前请求不一致',
        '$.plan.catalog_version',
      ));
    }
    if (snapshot.presentation.last_note !== request.note) {
      replayErrors.push(resultError(
        'replay_note_mismatch', '该方案成功应用时的说明与当前请求不一致', '$.note',
      ));
    }
    if (replayErrors.length) {
      return emptyResult(request, 'rejected', snapshot.presentation.version, replayErrors);
    }
    return emptyResult(request, 'applied', snapshot.presentation.version, [], [
      warning('idempotent_replay', '该方案已经成功应用，本次未重复写入'),
    ]);
  }

  const currentPresentationVersion = snapshot.presentation?.version ?? null;
  if (request.plan.base_presentation_version !== currentPresentationVersion) {
    return emptyResult(request, 'rejected', currentPresentationVersion, [resultError(
      'presentation_version_conflict', '画布呈现版本已变化，请重新检查画布',
      '$.plan.base_presentation_version',
    )]);
  }

  const desired = await buildDesired(
    request,
    snapshot,
    outlineTree.snapshot,
    componentSnapshots(componentRows),
    templateRuntimes,
    userTemplates,
  );
  const retirement = buildRetirementPlan(snapshot, desired.regions, userTemplates);
  const canvasStyle = buildCanvasStyleProposal(request, snapshot);
  const conflicts = [
    ...(canvasStyle ? [canvasStyle] : []),
    ...desired.proposals,
    ...retirement.proposals,
  ].flatMap(change => {
    const conflict = detectPresentationConflict({
      planId: request.plan.plan_id,
      targetPath: change.path,
      kind: change.kind,
      currentValue: change.current,
      proposedValue: change.proposed,
      aspect: change.aspect,
      existing: change.existing,
    });
    return conflict ? [conflict] : [];
  });
  const policy = resolvePolicy(conflicts, request);
  if (policy.error) {
    return emptyResult(request, 'rejected', snapshot.presentation?.version ?? null, [
      resultError('invalid_conflict_resolution', policy.error, '$.policy.conflict_resolutions'),
    ]);
  }
  if (policy.unresolved.length) {
    return {
      ...emptyResult(request, 'needs_decision', null),
      conflicts: policy.unresolved,
    };
  }
  const conflictPaths = new Set(conflicts.map(conflict => conflict.target_path));
  const preserveRetired = (paths: string[]) => paths.some(path => {
    if (!conflictPaths.has(path)) return false;
    const decision = policy.decisions.get(path);
    return !!decision && decision.resolution !== 'accept_ai';
  });

  const now = Date.now();
  const projectId = snapshot.projectId
    ?? stablePresentationId('project', request.topic_id);
  const statements: BatchStatement[] = [...cleanup.statements];
  const created: PresentationApplyItem[] = [];
  const updated: PresentationApplyItem[] = [];
  const preserved: PresentationApplyItem[] = [];
  const removed: PresentationApplyItem[] = [];
  const skipped: PresentationApplyItem[] = [];
  const retiredCardIds = new Set(retirement.cards.map(card => card.row.id));
  const retiredBlocksByCard = new Map<string, RetiredBlock[]>();
  for (const block of retirement.blocks) {
    const cardId = block.binding.parent_entity_id;
    if (!cardId || retiredCardIds.has(cardId)) continue;
    const group = retiredBlocksByCard.get(cardId) ?? [];
    group.push(block);
    retiredBlocksByCard.set(cardId, group);
  }
  if (!snapshot.projectId) {
    statements.push({
      sql: `INSERT INTO projects
        (id, name, source_topic_id, is_deleted, created_at, updated_at)
        VALUES (?, ?, ?, 0, ?, ?)`,
      params: [projectId, topicRows[0]?.name ?? '未命名主题', request.topic_id, now, now],
      expected_rows: 1,
    });
    for (const book of bookRows) {
      statements.push({
        sql: 'INSERT OR IGNORE INTO project_books (project_id, book_id, added_at) VALUES (?, ?, ?)',
        params: [projectId, book.id, now],
      });
    }
  }

  let newRegionIndex = 0;
  for (const region of desired.regions) {
    const regionLifecycleKeep = !!region.lifecyclePath && preserveRetired([region.lifecyclePath]);
    const currentRegionSlots = region.row ? parseJson<RawSlot[]>(region.row.slots_json, []) : [];
    const cardLayouts = new Map<string, { decision: ReturnType<typeof decisionValue>; value: JsonObject }>();
    const cardsForSlots: DesiredCard[] = [];
    const allowedCardIds = new Set<string>();
    const managedCardIds = new Set(region.cards.map(card => card.id));
    for (const card of region.cards) {
      const lifecycleKeep = !!card.lifecyclePath && preserveRetired([card.lifecyclePath]);
      const migrationKeep = !!card.migrationPath && preserveRetired([card.migrationPath]);
      const decision = decisionValue(
        targetPath('card', card.plan.claim_id, 'layout'),
        card.currentLayout,
        regionLifecycleKeep ? { ...asObject(card.proposedLayout), region_id: null } : card.proposedLayout,
        policy.decisions,
      );
      const value = asObject(decision.value);
      if (!value || typeof value.x !== 'number' || typeof value.y !== 'number'
        || typeof value.collapsed !== 'boolean'
        || !(value.region_id === null || typeof value.region_id === 'string')
        || !asObject(value.slot_data as JsonValue)) return emptyResult(
        request, 'rejected', snapshot.presentation?.version ?? null, [
        resultError('invalid_manual_merge', '卡片布局合并值必须是对象', targetPath('card', card.plan.claim_id, 'layout')),
      ]);
      cardLayouts.set(card.id, { decision, value });
      if (migrationKeep || decision.keep) managedCardIds.delete(card.id);
      if (!lifecycleKeep && !migrationKeep && !decision.keep && value.region_id === region.id) {
        allowedCardIds.add(card.id);
        cardsForSlots.push({
          ...card,
          plan: { ...card.plan, slot_data: asObject(value.slot_data as JsonValue) ?? card.plan.slot_data },
        });
      }
    }
    const adjustedSlots = [
      ...buildSlots(region.runtime, cardsForSlots, currentRegionSlots),
      ...unmanagedSlots(currentRegionSlots, managedCardIds),
    ];
    const adjustedProposedLayout = {
      ...(asObject(region.proposedLayout) ?? {}),
      slots: adjustedSlots,
    } as unknown as JsonValue;
    const presentationDecision = decisionValue(
      targetPath('region', region.issueId, 'presentation'),
      region.currentPresentation,
      region.proposedPresentation,
      policy.decisions,
    );
    const layoutDecision = decisionValue(
      targetPath('region', region.issueId, 'layout'),
      region.currentLayout,
      adjustedProposedLayout,
      policy.decisions,
    );
    const finalPresentation = asObject(presentationDecision.value);
    const finalLayout = asObject(layoutDecision.value);
    if (!finalPresentation || typeof finalPresentation.name !== 'string'
      || !asObject(finalPresentation.params as JsonValue)) {
      return emptyResult(request, 'rejected', snapshot.presentation?.version ?? null, [
        resultError('invalid_manual_merge', '区域呈现合并值缺少 name/template/params', targetPath('region', region.issueId, 'presentation')),
      ]);
    }
    if (!finalLayout || typeof finalLayout.x !== 'number' || typeof finalLayout.y !== 'number'
      || typeof finalLayout.rows !== 'number' || typeof finalLayout.cols !== 'number'
      || !Array.isArray(finalLayout.slots)) {
      return emptyResult(request, 'rejected', snapshot.presentation?.version ?? null, [
        resultError('invalid_manual_merge', '区域布局合并值缺少 x/y/rows/cols/slots', targetPath('region', region.issueId, 'layout')),
      ]);
    }
    const finalSlots = slotsWithAllowedCards(
      finalLayout.slots as unknown as RawSlot[], managedCardIds, allowedCardIds,
    );
    finalLayout.slots = finalSlots as unknown as JsonValue;
    const finalSlotByCard = new Map<string, { regionId: string; slot: RawSlot }>();
    collectSlots(finalSlots, region.id, finalSlotByCard);
    const finalTemplateId = typeof finalPresentation.template === 'string'
      ? finalPresentation.template : region.runtime.canonicalKey;
    const finalRuntime = templateRuntimes.runtimes.get(finalTemplateId) ?? null;
    if (!presentationDecision.keep && !finalRuntime) {
      return emptyResult(request, 'rejected', snapshot.presentation?.version ?? null, [
        resultError('invalid_manual_merge', '区域呈现引用了未知模板', targetPath('region', region.issueId, 'presentation')),
      ]);
    }
    if (!region.row && finalLayout.x === 0) finalLayout.x = newRegionIndex * 980;
    if (!region.row) newRegionIndex += 1;

    for (const card of region.cards) {
      const lifecycleKeep = !!card.lifecyclePath && preserveRetired([card.lifecyclePath]);
      const migrationKeep = !!card.migrationPath && preserveRetired([card.migrationPath]);
      if (lifecycleKeep) {
        statements.push(bindingStatement(card.binding, {
          topicId: request.topic_id, entityType: 'card', entityId: card.id, parentId: region.id,
          outlineIds: [card.plan.claim_id], blockKey: null, contentMode: null,
          outlineVersion: request.plan.outline_version,
        }, now));
        statements.push(...lifecycleAspectStatements(snapshot, 'card', card.id, 'deleted', true, now));
        skipped.push(item('card', card.id, [card.plan.claim_id], '保留用户物理删除的卡片 tombstone'));
        continue;
      }
      if (migrationKeep) {
        preserved.push(item('card', card.id, [card.plan.claim_id], '旧卡正文已被用户修改，保持原样且不接管'));
        continue;
      }
      const titleDecision = decisionValue(
        targetPath('card', card.plan.claim_id, 'title'),
        card.row?.title ?? '',
        outlineTree.snapshot.nodes.find(node => node.id === card.plan.claim_id)?.text ?? '',
        policy.decisions,
      );
      if (typeof titleDecision.value !== 'string') return emptyResult(
        request, 'rejected', snapshot.presentation?.version ?? null,
        [resultError('invalid_manual_merge', '卡片标题合并值必须是字符串', targetPath('card', card.plan.claim_id, 'title'))],
      );
      const cardPresentationPath = targetPath('card', card.plan.claim_id, 'presentation');
      let cardPresentationDecision = decisionValue(
        cardPresentationPath,
        card.currentPresentation, card.proposedPresentation, policy.decisions,
      );
      const cardPresentationResolution = policy.decisions.get(cardPresentationPath);
      if (cardPresentationResolution?.resolution === 'manual_merge') {
        const mergedHash = presentationHash(cardPresentationResolution.merged_value);
        if (mergedHash === presentationHash(card.currentPresentation)) {
          cardPresentationDecision = { keep: true, value: card.currentPresentation };
        } else if (mergedHash === presentationHash(card.proposedPresentation)) {
          cardPresentationDecision = { keep: false, value: card.proposedPresentation };
        } else {
          return emptyResult(request, 'rejected', snapshot.presentation?.version ?? null, [
            resultError(
              'invalid_manual_merge',
              '卡片呈现父级合并值必须选择当前结构或建议结构',
              cardPresentationPath,
            ),
          ]);
        }
      }
      const cardPresentationKeep = cardPresentationDecision.keep;
      const layoutCard = cardLayouts.get(card.id)!;
      const requestedLayout = layoutCard.value;
      const finalSlot = finalSlotByCard.get(card.id)?.slot;
      const actualLayout = {
        x: typeof requestedLayout.x === 'number' ? requestedLayout.x : card.row?.x ?? 0,
        y: typeof requestedLayout.y === 'number' ? requestedLayout.y : card.row?.y ?? 0,
        collapsed: typeof requestedLayout.collapsed === 'boolean'
          ? requestedLayout.collapsed : card.row?.collapsed === 1,
        region_id: finalSlot ? region.id : null,
        slot_data: finalSlot?.data ?? {},
        offset: finalSlot?.offset ?? null,
        reveal: finalSlot?.reveal ?? null,
      } as JsonValue;
      const actualLayoutObject = asObject(actualLayout)!;
      const desiredNodes: PresentationDocNode[] = [];
      for (const block of card.blocks) {
        const currentContent = blockContentValue(block.currentNode);
        const currentBlockPresentation = blockPresentationValue(block.currentNode);
        const contentDecision = decisionValue(
          block.contentPath, currentContent, blockContentValue(block.proposedNode), policy.decisions,
        );
        const presentationBlockDecision = decisionValue(
          block.presentationPath, currentBlockPresentation,
          blockPresentationValue(block.proposedNode), policy.decisions,
        );
        const currentComponentData = block.currentNode ? blockComponentData(block.currentNode) : null;
        const componentDecision = block.componentDataPath
          ? decisionValue(
              block.componentDataPath, currentComponentData ?? {},
              blockComponentData(block.proposedNode) ?? {}, policy.decisions,
            ) : null;
        if (cardPresentationKeep && !block.currentNode) {
          if (block.binding) statements.push(bindingStatement(block.binding, {
            topicId: request.topic_id, entityType: 'block', entityId: block.id, parentId: card.id,
            outlineIds: block.plan.outline_node_ids, blockKey: block.plan.key,
            contentMode: 'suppressed', outlineVersion: request.plan.outline_version,
          }, now));
          skipped.push(item(
            'block', block.id, block.plan.outline_node_ids,
            '卡片呈现已锁定，未新增内容块',
          ));
          continue;
        }
        const presentationUnchanged = presentationHash(currentBlockPresentation)
          === presentationHash(blockPresentationValue(block.proposedNode));
        const node = composeFinalBlockNode(
          block.proposedNode,
          cardPresentationKeep && !presentationUnchanged ? currentContent : contentDecision.value,
          cardPresentationKeep ? currentBlockPresentation : presentationBlockDecision.value,
          cardPresentationKeep ? currentComponentData : componentDecision?.value ?? null,
        );
        if (!node) {
          if (block.binding && contentDecision.keep && currentContent === null) {
            statements.push(bindingStatement(block.binding, {
              topicId: request.topic_id, entityType: 'block', entityId: block.id, parentId: card.id,
              outlineIds: block.plan.outline_node_ids, blockKey: block.plan.key,
              contentMode: 'suppressed', outlineVersion: request.plan.outline_version,
            }, now));
            skipped.push(item('block', block.id, block.plan.outline_node_ids, '保留用户删除的生成块'));
            continue;
          }
          return emptyResult(request, 'rejected', snapshot.presentation?.version ?? null, [
            resultError('invalid_manual_merge', '内容块合并后的 content/presentation/component_data 结构不合法', block.contentPath),
          ]);
        }
        desiredNodes.push(node);
        statements.push(bindingStatement(block.binding, {
          topicId: request.topic_id, entityType: 'block', entityId: block.id, parentId: card.id,
          outlineIds: block.plan.outline_node_ids, blockKey: block.plan.key,
          contentMode: 'auto', outlineVersion: request.plan.outline_version,
        }, now));
        if (!contentDecision.keep || !block.binding) statements.push(...aspectStatements(
          snapshot, 'block', block.id, 'content', blockContentValue(node), now,
        ));
        if (!presentationBlockDecision.keep || !block.binding) statements.push(...aspectStatements(
          snapshot, 'block', block.id, 'presentation', blockPresentationValue(node), now,
        ));
        const data = blockComponentData(node);
        if (data && (!componentDecision?.keep || !block.binding)) statements.push(...aspectStatements(
          snapshot, 'block', block.id, 'component_data', data, now,
        ));
        (block.binding ? updated : created).push(item(
          'block', block.id, block.plan.outline_node_ids,
          block.binding ? '更新大纲生成内容块' : '创建大纲生成内容块',
        ));
      }
      for (const retired of retiredBlocksByCard.get(card.id) ?? []) {
        if (cardPresentationKeep) {
          if (retired.node) desiredNodes.push(retired.node);
          skipped.push(item(
            'block', retired.binding.entity_id, bindingSourceIds(retired.binding),
            '卡片呈现已锁定，保留退出方案的原内容块',
          ));
          continue;
        }
        if (preserveRetired(retired.paths)) {
          if (retired.node) {
            desiredNodes.push(detachPresentationBlock(retired.node));
            statements.push(...removeManagementStatements(retired.binding));
            removed.push(item(
              'block', retired.binding.entity_id, bindingSourceIds(retired.binding),
              '内容块已退出当前方案，解除 AI 绑定并保留为用户内容',
            ));
          } else {
            statements.push(bindingStatement(retired.binding, {
              topicId: request.topic_id,
              entityType: 'block', entityId: retired.binding.entity_id,
              parentId: retired.binding.parent_entity_id,
              outlineIds: bindingSourceIds(retired.binding),
              blockKey: retired.binding.plan_block_key,
              contentMode: 'suppressed', outlineVersion: request.plan.outline_version,
            }, now));
            skipped.push(item(
              'block', retired.binding.entity_id, bindingSourceIds(retired.binding),
              '保留用户删除生成块的 suppressed 状态',
            ));
          }
        } else {
          statements.push(...removeManagementStatements(retired.binding));
          removed.push(item(
            'block', retired.binding.entity_id, bindingSourceIds(retired.binding),
            '删除已退出方案且未被用户修改或锁定的生成块',
          ));
        }
      }
      const document = reconcilePresentationDocument(card.currentDocument, desiredNodes);
      const docJson = JSON.stringify(document);
      const title = titleDecision.value;
      if (card.row) {
        if (card.row.title !== title || card.row.doc_json !== docJson
          || card.row.x !== actualLayoutObject.x || card.row.y !== actualLayoutObject.y
          || card.row.collapsed !== (actualLayoutObject.collapsed ? 1 : 0)) {
          statements.push({
            sql: `UPDATE canvas_cards
              SET title = ?, doc_json = ?, x = ?, y = ?, collapsed = ?, updated_at = ?
              WHERE id = ? AND title = ? AND doc_json = ? AND x = ? AND y = ? AND collapsed = ?`,
            params: [
              title, docJson, actualLayoutObject.x, actualLayoutObject.y,
              actualLayoutObject.collapsed ? 1 : 0, now,
              card.id, card.row.title, card.row.doc_json, card.row.x, card.row.y, card.row.collapsed,
            ],
            expected_rows: 1,
          });
          updated.push(item('card', card.id, [card.plan.claim_id], '更新观点卡标题或正文'));
        } else preserved.push(item('card', card.id, [card.plan.claim_id], '观点卡无需修改'));
      } else {
        statements.push({
          sql: `INSERT INTO canvas_cards
            (id, scope_kind, scope_id, x, y, title, doc_json, collapsed, created_at, updated_at)
            VALUES (?, 'project', ?, ?, ?, ?, ?, 0, ?, ?)`,
          params: [
            card.id, projectId, actualLayoutObject.x, actualLayoutObject.y,
            title, docJson, now, now,
          ],
          expected_rows: 1,
        });
        created.push(item('card', card.id, [card.plan.claim_id], '创建观点卡'));
      }
      statements.push(bindingStatement(card.binding, {
        topicId: request.topic_id,
        entityType: 'card', entityId: card.id, parentId: region.id,
        outlineIds: [card.plan.claim_id], blockKey: null, contentMode: null,
        outlineVersion: request.plan.outline_version,
      }, now));
      if (!titleDecision.keep || !card.binding) statements.push(...aspectStatements(snapshot, 'card', card.id, 'title', title, now));
      if (!layoutCard.decision.keep || !card.binding) statements.push(...aspectStatements(snapshot, 'card', card.id, 'layout', actualLayout, now));
      if (!cardPresentationDecision.keep || !card.binding) statements.push(...aspectStatements(
        snapshot, 'card', card.id, 'presentation', cardPresentationSummary(docJson), now,
      ));
      if (card.lifecyclePath) statements.push(...lifecycleAspectStatements(
        snapshot, 'card', card.id, 'present', false, now,
      ));
      statements.push({
        sql: 'UPDATE outline_nodes SET canvas_card_id = ?, updated_at = ? WHERE id = ? AND topic_id = ?',
        params: [card.id, now, card.plan.claim_id, request.topic_id],
        expected_rows: 1,
      });
    }

    if (regionLifecycleKeep) {
      statements.push(bindingStatement(region.binding, {
        topicId: request.topic_id, entityType: 'region', entityId: region.id, parentId: null,
        outlineIds: [region.issueId], blockKey: null, contentMode: null,
        outlineVersion: request.plan.outline_version,
      }, now));
      statements.push(...lifecycleAspectStatements(snapshot, 'region', region.id, 'deleted', true, now));
      skipped.push(item('region', region.id, [region.issueId], '保留用户物理删除的区域 tombstone'));
      continue;
    }
    const presentationParams = asObject(finalPresentation.params as JsonValue)!;
    const regionName = finalPresentation.name;
    const regionSource = presentationDecision.keep && region.row
      ? region.row.source : (finalRuntime ?? region.runtime).source;
    const regionSlotModel = presentationDecision.keep && region.row
      ? region.row.slot_model : (finalRuntime ?? region.runtime).slotModel;
    const paramsJson = JSON.stringify(presentationParams);
    const slotsJson = JSON.stringify(finalSlots);
    const regionX = finalLayout.x as number;
    const regionY = finalLayout.y as number;
    const regionRows = finalLayout.rows as number;
    const regionCols = finalLayout.cols as number;
    if (region.row) {
      if (region.row.name !== regionName
        || region.row.source !== regionSource
        || region.row.params_json !== paramsJson
        || region.row.slots_json !== slotsJson
        || region.row.x !== regionX || region.row.y !== regionY
        || region.row.rows !== regionRows || region.row.cols !== regionCols) {
        statements.push({
          sql: `UPDATE canvas_regions
            SET name = ?, slot_model = ?, source = ?, params_json = ?, slots_json = ?,
                x = ?, y = ?, rows = ?, cols = ?, updated_at = ?
            WHERE id = ? AND name = ? AND source = ? AND params_json = ? AND slots_json = ?
              AND x = ? AND y = ? AND rows = ? AND cols = ?`,
          params: [
            regionName, regionSlotModel, regionSource, paramsJson, slotsJson,
            regionX, regionY, regionRows, regionCols, now,
            region.id, region.row.name, region.row.source, region.row.params_json, region.row.slots_json,
            region.row.x, region.row.y, region.row.rows, region.row.cols,
          ],
          expected_rows: 1,
        });
        updated.push(item('region', region.id, [region.issueId], '更新议题区域模板、参数或槽位'));
      } else preserved.push(item('region', region.id, [region.issueId], '议题区域无需修改'));
    } else {
      statements.push({
        sql: `INSERT INTO canvas_regions
          (id, scope_kind, scope_id, name, slot_model, source, x, y, params_json, slots_json,
           rows, cols, created_at, updated_at)
          VALUES (?, 'project', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          region.id, projectId, regionName, regionSlotModel, regionSource,
          regionX, regionY, paramsJson, slotsJson, regionRows, regionCols, now, now,
        ],
        expected_rows: 1,
      });
      created.push(item('region', region.id, [region.issueId], '创建议题区域'));
    }
    const styleDecision = region.stylePath
      ? decisionValue(region.stylePath, region.currentStyle, region.proposedStyle, policy.decisions)
      : null;
    if (styleDecision && !isStyleRefValue(styleDecision.value)) {
      return emptyResult(request, 'rejected', snapshot.presentation?.version ?? null, [
        resultError('invalid_manual_merge', '区域样式合并值必须是样式预设引用或 null', region.stylePath!),
      ]);
    }
    statements.push(bindingStatement(region.binding, {
      topicId: request.topic_id,
      entityType: 'region', entityId: region.id, parentId: null,
      outlineIds: [region.issueId], blockKey: null, contentMode: null,
      outlineVersion: request.plan.outline_version,
      ...(styleDecision ? { styleRef: styleDecision.value } : {}),
    }, now));
    if (styleDecision) {
      if (!styleDecision.keep || !region.binding) statements.push(...aspectStatements(
        snapshot, 'region', region.id, 'style', styleDecision.value, now,
      ));
      if (!styleDecision.keep
        && presentationHash(styleDecision.value) !== presentationHash(region.currentStyle)) {
        updated.push(item(
          'region', region.id, [region.issueId],
          styleDecision.value === null ? '清除区域样式覆盖' : '更新区域样式覆盖',
        ));
      }
    }
    if (!presentationDecision.keep || !region.binding) statements.push(...aspectStatements(
      snapshot, 'region', region.id, 'presentation', {
        name: regionName, template: finalTemplateId, params: presentationParams,
      }, now,
    ));
    if (!layoutDecision.keep || !region.binding) statements.push(...aspectStatements(
      snapshot, 'region', region.id, 'layout', finalLayout, now,
    ));
    if (region.lifecyclePath) statements.push(...lifecycleAspectStatements(
      snapshot, 'region', region.id, 'present', false, now,
    ));
    statements.push({
      sql: 'UPDATE outline_nodes SET canvas_region_id = ?, updated_at = ? WHERE id = ? AND topic_id = ?',
      params: [region.id, now, region.issueId, request.topic_id],
      expected_rows: 1,
    });
  }

  for (const retiredCard of retirement.cards) {
    const childBlocks = retirement.blocks.filter(block =>
      block.binding.parent_entity_id === retiredCard.row.id);
    const current = snapshot.documents.get(retiredCard.row.id)
      ?? reconcilePresentationDocument({ type: 'doc', content: [{ type: 'paragraph' }] }, []);
    const keepCard = countUserBlocks(current) > 0 || preserveRetired([
      ...retiredCard.paths,
      ...childBlocks.flatMap(block => block.paths),
    ]);
    const outlineIds = bindingSourceIds(retiredCard.binding);
    if (keepCard) {
      const detached = {
        ...current,
        content: current.content.map(node =>
          generatedBlockId(node) ? detachPresentationBlock(node) : node),
      };
      const docJson = JSON.stringify(detached);
      statements.push({
        sql: `UPDATE canvas_cards SET doc_json = ?, updated_at = ?
          WHERE id = ? AND title = ? AND doc_json = ? AND x = ? AND y = ? AND collapsed = ?`,
        params: [
          docJson, now, retiredCard.row.id, retiredCard.row.title, retiredCard.row.doc_json,
          retiredCard.row.x, retiredCard.row.y, retiredCard.row.collapsed,
        ],
        expected_rows: 1,
      });
      preserved.push(item(
        'card', retiredCard.row.id, outlineIds,
        '观点卡已退出当前方案，解除 AI 绑定并保留用户内容',
      ));
    } else {
      statements.push({
        sql: `DELETE FROM canvas_cards
          WHERE id = ? AND title = ? AND doc_json = ? AND x = ? AND y = ? AND collapsed = ?`,
        params: [
          retiredCard.row.id, retiredCard.row.title, retiredCard.row.doc_json,
          retiredCard.row.x, retiredCard.row.y, retiredCard.row.collapsed,
        ],
        expected_rows: 1,
      });
      removed.push(item(
        'card', retiredCard.row.id, outlineIds,
        '删除已退出方案且未被用户修改、锁定或追加内容的观点卡',
      ));
    }
    for (const block of childBlocks) {
      statements.push(...removeManagementStatements(block.binding));
      removed.push(item(
        'block', block.binding.entity_id, bindingSourceIds(block.binding),
        keepCard ? '随观点卡解除 AI 绑定并保留可见内容' : '随观点卡安全删除生成块',
      ));
    }
    statements.push(...removeManagementStatements(retiredCard.binding));
    for (const outlineId of outlineIds) {
      statements.push({
        sql: `UPDATE outline_nodes SET canvas_card_id = NULL, updated_at = ?
          WHERE id = ? AND topic_id = ? AND canvas_card_id = ?`,
        params: [now, outlineId, request.topic_id, retiredCard.row.id],
      });
    }
  }

  for (const retiredRegion of retirement.regions) {
    const keepRegion = preserveRetired(retiredRegion.paths);
    const outlineIds = bindingSourceIds(retiredRegion.binding);
    if (keepRegion) {
      statements.push({
        sql: `UPDATE canvas_regions SET updated_at = updated_at
          WHERE id = ? AND name = ? AND source = ? AND params_json = ? AND slots_json = ?
            AND x = ? AND y = ? AND rows = ? AND cols = ?`,
        params: [
          retiredRegion.row.id, retiredRegion.row.name, retiredRegion.row.source,
          retiredRegion.row.params_json, retiredRegion.row.slots_json,
          retiredRegion.row.x, retiredRegion.row.y, retiredRegion.row.rows, retiredRegion.row.cols,
        ],
        expected_rows: 1,
      });
      preserved.push(item(
        'region', retiredRegion.row.id, outlineIds,
        '议题区域已退出当前方案，解除 AI 绑定并保留用户状态',
      ));
    } else {
      statements.push({
        sql: `DELETE FROM canvas_regions
          WHERE id = ? AND name = ? AND source = ? AND params_json = ? AND slots_json = ?
            AND x = ? AND y = ? AND rows = ? AND cols = ?`,
        params: [
          retiredRegion.row.id, retiredRegion.row.name, retiredRegion.row.source,
          retiredRegion.row.params_json, retiredRegion.row.slots_json,
          retiredRegion.row.x, retiredRegion.row.y, retiredRegion.row.rows, retiredRegion.row.cols,
        ],
        expected_rows: 1,
      });
      removed.push(item(
        'region', retiredRegion.row.id, outlineIds,
        '删除已退出方案且未被用户修改或锁定的议题区域',
      ));
    }
    statements.push(...removeManagementStatements(retiredRegion.binding));
    for (const outlineId of outlineIds) {
      statements.push({
        sql: `UPDATE outline_nodes SET canvas_region_id = NULL, updated_at = ?
          WHERE id = ? AND topic_id = ? AND canvas_region_id = ?`,
        params: [now, outlineId, request.topic_id, retiredRegion.row.id],
      });
    }
  }

  statements.push({
    sql: `UPDATE outline_versions SET seq = seq
      WHERE topic_id = ? AND seq = ?
        AND NOT EXISTS (SELECT 1 FROM outline_versions newer WHERE newer.topic_id = ? AND newer.seq > ?)`,
    params: [request.topic_id, request.plan.outline_version, request.topic_id, request.plan.outline_version],
    expected_rows: 1,
  });
  // 画布级样式跟着呈现行走：缺省不动这一列，裁定 keep_user 也不动（值本来就是用户那一份）
  const canvasStyleDecision = canvasStyle
    ? decisionValue(CANVAS_STYLE_PATH, canvasStyle.current, canvasStyle.proposed, policy.decisions)
    : null;
  if (canvasStyleDecision && !isStyleRefValue(canvasStyleDecision.value)) {
    return emptyResult(request, 'rejected', snapshot.presentation?.version ?? null, [
      resultError('invalid_manual_merge', '画布样式合并值必须是样式预设引用或 null', CANVAS_STYLE_PATH),
    ]);
  }
  const canvasStyleJson = canvasStyleDecision && !canvasStyleDecision.keep
    ? (canvasStyleDecision.value === null ? null : JSON.stringify(canvasStyleDecision.value))
    : undefined;
  const nextVersion = (snapshot.presentation?.version ?? 0) + 1;
  if (snapshot.presentation) {
    statements.push({
      sql: `UPDATE canvas_presentations
        SET version = ?, last_plan_id = ?, last_plan_hash = ?, outline_version = ?,
            last_note = ?, catalog_version = ?${canvasStyleJson === undefined ? '' : ', canvas_style_json = ?'}, updated_at = ?
        WHERE topic_id = ? AND version = ?`,
      params: [
        nextVersion, request.plan.plan_id, planHash, request.plan.outline_version,
        request.note, request.plan.catalog_version,
        ...(canvasStyleJson === undefined ? [] : [canvasStyleJson]), now,
        request.topic_id, snapshot.presentation.version,
      ],
      expected_rows: 1,
    });
  } else {
    statements.push({
      sql: `INSERT INTO canvas_presentations
        (topic_id, version, last_plan_id, last_plan_hash, outline_version, last_note,
         catalog_version, canvas_style_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        request.topic_id, nextVersion, request.plan.plan_id, planHash,
        request.plan.outline_version, request.note, request.plan.catalog_version,
        canvasStyleJson ?? null, now,
      ],
      expected_rows: 1,
    });
  }
  if (canvasStyleDecision) {
    if (!canvasStyleDecision.keep) statements.push(...aspectStatements(
      snapshot, 'canvas', request.topic_id, 'style', canvasStyleDecision.value, now,
    ));
    if (!canvasStyleDecision.keep
      && presentationHash(canvasStyleDecision.value) !== presentationHash(canvasStyle!.current)) {
      (canvasStyle!.current === null ? created : updated).push(item(
        'canvas', request.topic_id, [],
        canvasStyleDecision.value === null ? '清除画布样式' : '应用画布样式预设',
      ));
    }
  }

  await executeBatchAtomic(statements);
  await refreshLoadedPresentationScope(projectId);
  emitPresentationChanged({ projectId, topicId: request.topic_id });
  return {
    schema_version: PRESENTATION_SCHEMA_VERSION,
    plan_id: request.plan.plan_id,
    topic_id: request.topic_id,
    outline_version: request.plan.outline_version,
    presentation_version: nextVersion,
    status: 'applied',
    conflicts: [],
    created,
    updated,
    preserved,
    removed,
    skipped,
    errors: [],
    warnings: [],
  };
}
