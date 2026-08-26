import {
  PRESENTATION_SCHEMA_VERSION,
  aspectState,
  blockComponentData,
  blockComponentRef,
  blockContentValue,
  blockPresentationValue,
  blockType,
  buildCanvasPresentationState,
  builtinTemplateRefFromSource,
  cardPresentationSummary,
  countUserBlocks,
  findGeneratedBlocks,
  parsePresentationDocument,
  type BlockPresentationState,
  type CanvasPresentationState,
  type CardPresentationState,
  type JsonValue,
  type PresentationInspection,
  type PresentationDocument,
  type RegionPresentationState,
} from '@reading/core/presentation';
import { getDb } from '@/services/db';
import type { DbLike } from '@/services/canvas/dbUtil';
import type { RawSlot } from '@/services/canvas/templateEngine';
import { readCanvasPresentationCatalog } from './catalog';

export interface PresentationRow {
  topic_id: string;
  version: number;
  last_plan_id: string | null;
  last_plan_hash: string | null;
  outline_version: number;
  last_note: string;
  catalog_version: number;
  canvas_style_json: string | null;
  updated_at: number;
}

export interface BindingRow {
  topic_id: string;
  entity_type: 'region' | 'card' | 'block';
  entity_id: string;
  parent_entity_id: string | null;
  outline_node_ids_json: string;
  plan_block_key: string | null;
  content_mode: 'auto' | 'overridden' | 'suppressed' | 'detached' | null;
  style_ref_json: string | null;
  last_outline_version: number;
  created_at: number;
  updated_at: number;
}

export interface AspectRow {
  entity_type: 'canvas' | 'region' | 'card' | 'block';
  entity_id: string;
  aspect: string;
  locked: number;
  last_ai_hash: string | null;
  last_ai_value_json: string | null;
  updated_at: number;
}

export interface RegionRow {
  id: string;
  name: string;
  slot_model: string;
  source: string;
  x: number;
  y: number;
  params_json: string;
  slots_json: string;
  rows: number;
  cols: number;
  created_at: number;
  updated_at: number;
}

export interface CardRow {
  id: string;
  x: number;
  y: number;
  title: string;
  doc_json: string;
  collapsed: number;
  created_at: number;
  updated_at: number;
}

export interface PresentationSnapshot {
  topicId: string;
  outlineVersion: number;
  presentation: PresentationRow | null;
  projectId: string | null;
  regions: RegionRow[];
  cards: CardRow[];
  bindings: BindingRow[];
  aspects: AspectRow[];
  documents: Map<string, PresentationDocument>;
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function aspectKey(entityType: string, entityId: string, aspect: string): string {
  return `${entityType}:${entityId}:${aspect}`;
}

export {
  aspectBaseValue,
  detectPresentationConflict,
  presentationHash,
  stablePresentationId,
} from '@reading/core/presentation';

export async function loadPresentationSnapshot(
  topicId: string,
  db?: DbLike,
): Promise<PresentationSnapshot> {
  const database = db ?? await getDb();
  const [versions, presentations, projects, bindings, aspects, canvasAspects] = await Promise.all([
    database.select<Array<{ seq: number }>>(
      'SELECT seq FROM outline_versions WHERE topic_id = ? ORDER BY seq DESC LIMIT 1',
      [topicId],
    ),
    database.select<PresentationRow[]>('SELECT * FROM canvas_presentations WHERE topic_id = ?', [topicId]),
    database.select<Array<{ id: string }>>(
      'SELECT id FROM projects WHERE source_topic_id = ? AND is_deleted = 0 LIMIT 1',
      [topicId],
    ),
    database.select<BindingRow[]>(
      'SELECT * FROM canvas_presentation_bindings WHERE topic_id = ? ORDER BY created_at',
      [topicId],
    ),
    database.select<AspectRow[]>(
      `SELECT a.* FROM canvas_presentation_aspects a
       JOIN canvas_presentation_bindings b
         ON b.entity_type = a.entity_type AND b.entity_id = a.entity_id
       WHERE b.topic_id = ?`,
      [topicId],
    ),
    // 画布级受管理属性没有绑定行，上面的 JOIN 取不到，单独读一次
    database.select<AspectRow[]>(
      `SELECT * FROM canvas_presentation_aspects
       WHERE entity_type = 'canvas' AND entity_id = ?`,
      [topicId],
    ),
  ]);
  const projectId = projects[0]?.id ?? null;
  const [regions, cards] = projectId
    ? await Promise.all([
        database.select<RegionRow[]>(
          `SELECT id, name, slot_model, source, x, y, params_json, slots_json,
                  rows, cols, created_at, updated_at
           FROM canvas_regions WHERE scope_kind = 'project' AND scope_id = ? ORDER BY created_at`,
          [projectId],
        ),
        database.select<CardRow[]>(
          `SELECT id, x, y, title, doc_json, collapsed, created_at, updated_at
           FROM canvas_cards WHERE scope_kind = 'project' AND scope_id = ? ORDER BY created_at`,
          [projectId],
        ),
      ])
    : [[], []];
  return {
    topicId,
    outlineVersion: Number(versions[0]?.seq ?? 0),
    presentation: presentations[0] ?? null,
    projectId,
    regions,
    cards,
    bindings,
    aspects: [...aspects, ...canvasAspects],
    documents: new Map(cards.map(card => [card.id, parsePresentationDocument(card.doc_json)])),
  };
}

function slotsOf(row: RegionRow): RawSlot[] {
  const value = parseJson<unknown>(row.slots_json, []);
  return Array.isArray(value) ? value as RawSlot[] : [];
}

function collectSlotCards(slots: RawSlot[], regionId: string, out: Map<string, { regionId: string; slot: RawSlot }>) {
  for (const slot of slots) {
    if (slot.cardId) out.set(slot.cardId, { regionId, slot });
    if (slot.children) collectSlotCards(slot.children, regionId, out);
  }
}

export function snapshotToState(snapshot: PresentationSnapshot): CanvasPresentationState {
  const bindingByEntity = new Map(snapshot.bindings.map(row => [`${row.entity_type}:${row.entity_id}`, row]));
  const aspectByKey = new Map(snapshot.aspects.map(row => [aspectKey(row.entity_type, row.entity_id, row.aspect), row]));
  const slotCards = new Map<string, { regionId: string; slot: RawSlot }>();
  snapshot.regions.forEach(region => collectSlotCards(slotsOf(region), region.id, slotCards));

  const regions: RegionPresentationState[] = snapshot.regions.map(region => {
    const binding = bindingByEntity.get(`region:${region.id}`);
    const layout = {
      x: region.x,
      y: region.y,
      slots: slotsOf(region),
      rows: region.rows,
      cols: region.cols,
    } as unknown as JsonValue;
    const presentation = {
      name: region.name,
      template: builtinTemplateRefFromSource(region.source),
      params: parseJson<JsonValue>(region.params_json, {}),
    } as JsonValue;
    return {
      region_id: region.id,
      issue_id: binding ? parseJson<string[]>(binding.outline_node_ids_json, [])[0] ?? null : null,
      template: builtinTemplateRefFromSource(region.source),
      layout_state: aspectState(layout, aspectByKey.get(aspectKey('region', region.id, 'layout'))),
      presentation_state: aspectState(
        presentation,
        aspectByKey.get(aspectKey('region', region.id, 'presentation')),
      ),
      style_state: aspectState(
        binding?.style_ref_json ? parseJson<JsonValue>(binding.style_ref_json, null) : null,
        aspectByKey.get(aspectKey('region', region.id, 'style')),
      ),
    };
  });

  const cards: CardPresentationState[] = snapshot.cards.map(card => {
    const binding = bindingByEntity.get(`card:${card.id}`);
    const document = snapshot.documents.get(card.id) ?? parsePresentationDocument('');
    const slot = slotCards.get(card.id);
    const generated = findGeneratedBlocks(document).size;
    const layout = {
      x: card.x,
      y: card.y,
      collapsed: card.collapsed === 1,
      region_id: slot?.regionId ?? null,
      slot_data: slot?.slot.data ?? {},
      offset: slot?.slot.offset ?? null,
      reveal: slot?.slot.reveal ?? null,
    } as JsonValue;
    return {
      card_id: card.id,
      claim_id: binding ? parseJson<string[]>(binding.outline_node_ids_json, [])[0] ?? null : null,
      region_id: slot?.regionId ?? null,
      title_state: aspectState(card.title, aspectByKey.get(aspectKey('card', card.id, 'title'))),
      layout_state: aspectState(layout, aspectByKey.get(aspectKey('card', card.id, 'layout'))),
      presentation_state: aspectState(
        cardPresentationSummary(card.doc_json),
        aspectByKey.get(aspectKey('card', card.id, 'presentation')),
      ),
      generated_block_count: generated,
      user_block_count: countUserBlocks(document),
      component_block_count: [...findGeneratedBlocks(document).values()]
        .filter(node => node.type === 'compBlock').length,
      estimated_chars: JSON.stringify(document).length,
    };
  });

  const cardById = new Map(snapshot.cards.map(card => [card.id, card]));
  const blocks: BlockPresentationState[] = snapshot.bindings
    .filter(binding => binding.entity_type === 'block')
    .map(binding => {
      const document = binding.parent_entity_id
        ? snapshot.documents.get(binding.parent_entity_id) : undefined;
      const node = document ? findGeneratedBlocks(document).get(binding.entity_id) ?? null : null;
      const contentAspect = aspectByKey.get(aspectKey('block', binding.entity_id, 'content'));
      const presentationAspect = aspectByKey.get(aspectKey('block', binding.entity_id, 'presentation'));
      const componentDataAspect = aspectByKey.get(aspectKey('block', binding.entity_id, 'component_data'));
      const currentContent = blockContentValue(node);
      const contentState = aspectState(currentContent, contentAspect);
      const derivedMode = !node ? 'suppressed'
        : contentState.user_modified ? 'overridden'
          : binding.content_mode ?? 'auto';
      return {
        block_id: binding.entity_id,
        card_id: binding.parent_entity_id ?? '',
        plan_block_key: binding.plan_block_key,
        outline_node_ids: parseJson<string[]>(binding.outline_node_ids_json, []),
        block_type: blockType(node),
        component: node ? blockComponentRef(node) : null,
        content_mode: derivedMode,
        content_state: contentState,
        presentation_state: aspectState(
          blockPresentationValue(node),
          presentationAspect,
        ),
        component_data_state: node?.type === 'compBlock'
          ? aspectState(blockComponentData(node) ?? {}, componentDataAspect)
          : null,
        last_generated_hash: contentAspect?.last_ai_hash ?? null,
        last_outline_version: binding.last_outline_version,
      };
    })
    .filter(block => cardById.has(block.card_id));

  const managedRegions = new Set(snapshot.bindings.filter(row => row.entity_type === 'region').map(row => row.entity_id));
  const managedCards = new Set(snapshot.bindings.filter(row => row.entity_type === 'card').map(row => row.entity_id));
  return buildCanvasPresentationState({
    topic_id: snapshot.topicId,
    outline_version: snapshot.outlineVersion,
    presentation_version: snapshot.presentation?.version ?? null,
    is_empty: snapshot.regions.length === 0 && snapshot.cards.length === 0,
    style_state: aspectState(
      snapshot.presentation?.canvas_style_json
        ? parseJson<JsonValue>(snapshot.presentation.canvas_style_json, null) : null,
      aspectByKey.get(aspectKey('canvas', snapshot.topicId, 'style')),
    ),
    regions,
    cards,
    blocks,
    unmanaged_summary: {
      free_regions: snapshot.regions.filter(row => !managedRegions.has(row.id)).length,
      free_cards: snapshot.cards.filter(row => !managedCards.has(row.id)).length,
      user_blocks: snapshot.cards.reduce(
        (sum, card) => sum + countUserBlocks(snapshot.documents.get(card.id) ?? parsePresentationDocument('')),
        0,
      ),
    },
  });
}

export async function inspectCanvasPresentation(topicId: string): Promise<PresentationInspection> {
  const [catalog, snapshot] = await Promise.all([
    readCanvasPresentationCatalog(),
    loadPresentationSnapshot(topicId),
  ]);
  return {
    schema_version: PRESENTATION_SCHEMA_VERSION,
    topic_id: topicId,
    outline_version: snapshot.outlineVersion,
    catalog,
    state: snapshotToState(snapshot),
  };
}
