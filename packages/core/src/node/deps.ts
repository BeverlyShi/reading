/**
 * node/deps.ts — 无头侧的取数实现（McpToolDeps 的 Node 接线）。
 *
 * SQL 与前端逐条对照：listBooks ↔ bookService.getAllBooks、listTopics ↔
 * bookService.getAllTopics、listIndexStatus ↔ bookAnalysisService.getBookIndexStates、
 * listProjects ↔ projectService.listProjects、loadCardDocs ↔ canvas/cardDocs.listCardDocs、
 * findBookBySourceUrl ↔ bookService.findBookBySourceUrl。占位符换成 `?`（node:sqlite
 * 只认位置参数），列与排序一字不改。
 *
 * 只取工具真正用得上的列：前端 getAllBooks 还要拉 cover_data（base64 封面）、toc、
 * 阅读进度与转写就绪状态，那些是书架 UI 的需求，MCP 出参一个都不含——无头侧不为
 * 用不上的字段多扫两张表。
 */

import { readOutlineTree } from '../commands/outline.js';
import { createNodeHttp, resolveApiKey } from './http.js';
import { createNodeRetrievalPortsWithProbe } from './retrievalPorts.js';
import { createNodeSearchBooks } from './searchBooks.js';
import type { SqlExecutor } from '../db/types.js';
import {
  PRESENTATION_SCHEMA_VERSION,
  aspectState,
  blockComponentData,
  blockComponentRef,
  blockContentValue,
  blockPresentationValue,
  blockType,
  buildCanvasPresentationState,
  buildPresentationCatalog,
  builtinTemplateRefFromSource,
  cardPresentationSummary,
  COMPONENT_EXCLUDED_REASON,
  componentDescriptorFromManifest,
  countUserBlocks,
  findGeneratedBlocks,
  parsePresentationComponentSource,
  parsePresentationDocument,
  stylePresetDescriptorFromRow,
  userTemplateDescriptorFromRow,
  type BlockPresentationState,
  type CardPresentationState,
  type ComponentDescriptor,
  type ExcludedComponentNote,
  type JsonObject,
  type JsonValue,
  type PresentationInspection,
  type RegionPresentationState,
  type StylePresetRow,
  type UserTemplateRow,
} from '../presentation/index.js';
import type {
  McpBook,
  McpBookIndexStatus,
  McpCanvasScope,
  McpCardDoc,
  McpChunk,
  McpProjectRef,
  McpToolDeps,
  McpTopic,
} from '../tools/types.js';

interface BookRow {
  id: string;
  title: string;
  author: string | null;
  format: string;
  source_url: string | null;
  created_at: number;
  topic_id: string | null;
}

const BOOK_COLUMNS = 'id, title, author, format, source_url, created_at, topic_id';

function toMcpBook(row: BookRow): McpBook {
  return {
    id: row.id,
    title: row.title,
    ...(row.author ? { author: row.author } : {}),
    format: row.format,
    ...(row.source_url ? { sourceUrl: row.source_url } : {}),
    createdAt: row.created_at,
    topicId: row.topic_id,
  };
}

export async function listBooksFromDb(db: SqlExecutor): Promise<McpBook[]> {
  const rows = await db.select<BookRow[]>(
    `SELECT ${BOOK_COLUMNS} FROM books ORDER BY created_at DESC`,
  );
  return rows.map(toMcpBook);
}

export async function findBookBySourceUrlFromDb(db: SqlExecutor, url: string): Promise<McpBook | null> {
  const rows = await db.select<BookRow[]>(
    `SELECT ${BOOK_COLUMNS} FROM books WHERE source_url = ? ORDER BY created_at DESC LIMIT 1`,
    [url],
  );
  return rows.length > 0 ? toMcpBook(rows[0]) : null;
}

/** 全部主题（同前端 bookService.getAllTopics 的排序，多带一列 summary 给 browse_library 用）。 */
export async function listTopicsFromDb(db: SqlExecutor): Promise<McpTopic[]> {
  const rows = await db.select<Array<{ id: string; name: string; summary: string | null; source: string | null }>>(
    'SELECT id, name, summary, source FROM topics ORDER BY created_at DESC',
  );
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    ...(row.summary ? { summary: row.summary } : {}),
    source: row.source === 'user' ? 'user' : 'ai',
  }));
}

/**
 * 全部书的索引进度。前端逐本查（bookAnalysisService.getBookIndexStates 用 IN 批量），
 * 这里一次拉整张表——书架几百本，状态行也就几百行，比按 id 拼 IN 更省事。
 */
export async function listIndexStatusFromDb(db: SqlExecutor): Promise<McpBookIndexStatus[]> {
  const rows = await db.select<Array<{ book_id: string; embedding_status: string | null; phase1_done: number }>>(
    'SELECT book_id, embedding_status, phase1_done FROM mm_book_status',
  );
  return rows.map(row => ({
    bookId: row.book_id,
    embeddingStatus: row.embedding_status ?? 'pending',
    chunked: Boolean(row.phase1_done),
  }));
}

const CHUNK_COLUMNS = 'p.id, p.book_id, p.chapter_chunk_id, p.seq, p.text, c.chapter_title';

interface ChunkRow {
  id: string;
  book_id: string;
  chapter_chunk_id: string;
  seq: number;
  text: string;
  chapter_title: string | null;
}

function toMcpChunk(row: ChunkRow): McpChunk {
  return {
    id: row.id,
    bookId: row.book_id,
    chapterChunkId: row.chapter_chunk_id,
    seq: row.seq,
    text: row.text,
    ...(row.chapter_title ? { chapterTitle: row.chapter_title } : {}),
  };
}

/** 按 id 取一个段落块（章节标题 JOIN 自 chapter_chunks，同检索侧的取数口径）。 */
export async function findChunkFromDb(db: SqlExecutor, chunkId: string): Promise<McpChunk | null> {
  const rows = await db.select<ChunkRow[]>(
    `SELECT ${CHUNK_COLUMNS} FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON c.id = p.chapter_chunk_id
      WHERE p.id = ?`,
    [chunkId],
  );
  return rows.length > 0 ? toMcpChunk(rows[0]) : null;
}

/** 同一章的全部段落块，按 seq 升序 = 原文顺序（idx_paragraph_chunks_chapter 正好覆盖）。 */
export async function listChapterChunksFromDb(db: SqlExecutor, chapterChunkId: string): Promise<McpChunk[]> {
  const rows = await db.select<ChunkRow[]>(
    `SELECT ${CHUNK_COLUMNS} FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON c.id = p.chapter_chunk_id
      WHERE p.chapter_chunk_id = ? ORDER BY p.seq`,
    [chapterChunkId],
  );
  return rows.map(toMcpChunk);
}

/**
 * 活项目列表（is_deleted=0）+ 各自的成员书。
 * 前端逐项目查一次 getProjectBookIds（N+1），这里一次拉回整张 project_books 再内存分组——
 * 结果完全相同（每个项目的成员按 added_at 升序），只是少了 N 次往返。
 */
export async function listProjectsFromDb(db: SqlExecutor): Promise<McpProjectRef[]> {
  const rows = await db.select<Array<{ id: string; name: string; source_topic_id: string | null }>>(
    'SELECT id, name, source_topic_id FROM projects WHERE is_deleted = 0 ORDER BY updated_at DESC',
  );
  const members = await db.select<Array<{ project_id: string; book_id: string }>>(
    'SELECT project_id, book_id FROM project_books ORDER BY added_at',
  );
  const byProject = new Map<string, string[]>();
  for (const row of members) {
    const list = byProject.get(row.project_id);
    if (list) list.push(row.book_id);
    else byProject.set(row.project_id, [row.book_id]);
  }
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    sourceTopicId: row.source_topic_id,
    sourceBookIds: byProject.get(row.id) ?? [],
  }));
}

/** 某画布范围下的写作卡片（created_at 升序 = 先建的排前面，同 listCardDocs）。 */
export async function listCardDocsFromDb(db: SqlExecutor, scope: McpCanvasScope): Promise<McpCardDoc[]> {
  const rows = await db.select<Array<{ id: string; title: string; doc_json: string; updated_at: number }>>(
    'SELECT id, title, doc_json, updated_at FROM canvas_cards WHERE scope_kind = ? AND scope_id = ? ORDER BY created_at',
    [scope.kind, scope.id],
  );
  return rows.map(row => ({
    id: row.id,
    title: row.title,
    docJson: row.doc_json,
    updatedAt: row.updated_at,
  }));
}

interface PresentationBindingRow {
  topic_id: string;
  entity_type: 'region' | 'card' | 'block';
  entity_id: string;
  parent_entity_id: string | null;
  outline_node_ids_json: string;
  plan_block_key: string | null;
  content_mode: 'auto' | 'overridden' | 'suppressed' | 'detached' | null;
  style_ref_json: string | null;
  last_outline_version: number;
}

interface PresentationAspectRow {
  entity_type: 'canvas' | 'region' | 'card' | 'block';
  entity_id: string;
  aspect: string;
  locked: number;
  last_ai_hash: string | null;
  last_ai_value_json: string | null;
}

interface PresentationRegionRow {
  id: string;
  name: string;
  source: string;
  x: number;
  y: number;
  params_json: string;
  slots_json: string;
  rows: number;
  cols: number;
}

interface PresentationCardRow {
  id: string;
  x: number;
  y: number;
  title: string;
  doc_json: string;
  collapsed: number;
}

interface PresentationSlot {
  id: string;
  data?: JsonObject;
  cardId?: string;
  offset?: JsonObject;
  reveal?: string;
  children?: PresentationSlot[];
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function aspectKey(entityType: string, entityId: string, aspect: string): string {
  return `${entityType}:${entityId}:${aspect}`;
}

function collectSlotCards(
  slots: PresentationSlot[],
  regionId: string,
  result: Map<string, { regionId: string; slot: PresentationSlot }>,
) {
  for (const slot of slots) {
    if (slot.cardId) result.set(slot.cardId, { regionId, slot });
    if (slot.children) collectSlotCards(slot.children, regionId, result);
  }
}

/** 无头侧只读重建；没有承载项目时返回空 state，绝不隐式创建项目。 */
export async function inspectCanvasPresentationFromDb(
  db: SqlExecutor,
  topicId: string,
): Promise<PresentationInspection> {
  const [
    versions, presentations, projects, bindings, aspects, canvasAspects, components, stylePresets,
    userTemplates,
  ] = await Promise.all([
    db.select<Array<{ seq: number }>>(
      'SELECT seq FROM outline_versions WHERE topic_id = ? ORDER BY seq DESC LIMIT 1', [topicId],
    ),
    db.select<Array<{ version: number; canvas_style_json: string | null }>>(
      'SELECT version, canvas_style_json FROM canvas_presentations WHERE topic_id = ?', [topicId],
    ),
    db.select<Array<{ id: string }>>(
      'SELECT id FROM projects WHERE source_topic_id = ? AND is_deleted = 0 LIMIT 1', [topicId],
    ),
    db.select<PresentationBindingRow[]>(
      'SELECT * FROM canvas_presentation_bindings WHERE topic_id = ? ORDER BY created_at', [topicId],
    ),
    db.select<PresentationAspectRow[]>(
      `SELECT a.* FROM canvas_presentation_aspects a
       JOIN canvas_presentation_bindings b
         ON b.entity_type = a.entity_type AND b.entity_id = a.entity_id
       WHERE b.topic_id = ?`, [topicId],
    ),
    // 画布级受管理属性没有绑定行（整块画布不是被绑定的实体），上面的 JOIN 取不到，单独读一次
    db.select<PresentationAspectRow[]>(
      `SELECT * FROM canvas_presentation_aspects
       WHERE entity_type = 'canvas' AND entity_id = ?`, [topicId],
    ),
    db.select<Array<{ id: string; source: string; version: number; origin: string }>>(
      `SELECT id, source, version, origin FROM canvas_components
       WHERE status = 'published' ORDER BY created_at`,
    ),
    db.select<StylePresetRow[]>(
      `SELECT id, version, name, description, tokens_json, origin
       FROM canvas_style_presets WHERE status = 'published' ORDER BY id, version`,
    ),
    db.select<UserTemplateRow[]>(
      `SELECT id, name, version, origin FROM canvas_templates
       WHERE status = 'published' ORDER BY created_at`,
    ),
  ]);
  const projectId = projects[0]?.id ?? null;
  const [regions, cards] = projectId ? await Promise.all([
    db.select<PresentationRegionRow[]>(
      `SELECT id, name, source, x, y, params_json, slots_json, rows, cols
       FROM canvas_regions WHERE scope_kind = 'project' AND scope_id = ? ORDER BY created_at`,
      [projectId],
    ),
    db.select<PresentationCardRow[]>(
      `SELECT id, x, y, title, doc_json, collapsed
       FROM canvas_cards WHERE scope_kind = 'project' AND scope_id = ? ORDER BY created_at`,
      [projectId],
    ),
  ]) : [[], []] as [PresentationRegionRow[], PresentationCardRow[]];

  const bindingByEntity = new Map(bindings.map(row => [`${row.entity_type}:${row.entity_id}`, row]));
  const aspectByKey = new Map([...aspects, ...canvasAspects].map(row =>
    [aspectKey(row.entity_type, row.entity_id, row.aspect), row]));
  const slotCards = new Map<string, { regionId: string; slot: PresentationSlot }>();
  const slotsByRegion = new Map(regions.map(region => {
    const parsed = parseJson<unknown>(region.slots_json, []);
    const slots = Array.isArray(parsed) ? parsed as PresentationSlot[] : [];
    collectSlotCards(slots, region.id, slotCards);
    return [region.id, slots] as const;
  }));
  const docs = new Map(cards.map(card => [card.id, parsePresentationDocument(card.doc_json)]));

  const regionState: RegionPresentationState[] = regions.map(region => {
    const binding = bindingByEntity.get(`region:${region.id}`);
    const template = builtinTemplateRefFromSource(region.source);
    return {
      region_id: region.id,
      issue_id: binding ? parseJson<string[]>(binding.outline_node_ids_json, [])[0] ?? null : null,
      template,
      layout_state: aspectState({
        x: region.x, y: region.y, slots: slotsByRegion.get(region.id) ?? [],
        rows: region.rows, cols: region.cols,
      } as unknown as JsonValue, aspectByKey.get(aspectKey('region', region.id, 'layout'))),
      presentation_state: aspectState({
        name: region.name,
        template,
        params: parseJson<JsonValue>(region.params_json, {}),
      } as unknown as JsonValue, aspectByKey.get(aspectKey('region', region.id, 'presentation'))),
      style_state: aspectState(
        binding?.style_ref_json ? parseJson<JsonValue>(binding.style_ref_json, null) : null,
        aspectByKey.get(aspectKey('region', region.id, 'style')),
      ),
    };
  });

  const cardState: CardPresentationState[] = cards.map(card => {
    const binding = bindingByEntity.get(`card:${card.id}`);
    const document = docs.get(card.id) ?? parsePresentationDocument('');
    const generated = findGeneratedBlocks(document);
    const slot = slotCards.get(card.id);
    return {
      card_id: card.id,
      claim_id: binding ? parseJson<string[]>(binding.outline_node_ids_json, [])[0] ?? null : null,
      region_id: slot?.regionId ?? null,
      title_state: aspectState(card.title, aspectByKey.get(aspectKey('card', card.id, 'title'))),
      layout_state: aspectState({
        x: card.x, y: card.y, collapsed: card.collapsed === 1,
        region_id: slot?.regionId ?? null, slot_data: slot?.slot.data ?? {},
        offset: slot?.slot.offset ?? null, reveal: slot?.slot.reveal ?? null,
      }, aspectByKey.get(aspectKey('card', card.id, 'layout'))),
      presentation_state: aspectState(
        cardPresentationSummary(card.doc_json),
        aspectByKey.get(aspectKey('card', card.id, 'presentation')),
      ),
      generated_block_count: generated.size,
      user_block_count: countUserBlocks(document),
      component_block_count: [...generated.values()].filter(node => node.type === 'compBlock').length,
      estimated_chars: JSON.stringify(document).length,
    };
  });

  const cardIds = new Set(cards.map(card => card.id));
  const blockState: BlockPresentationState[] = bindings
    .filter(binding => binding.entity_type === 'block' && binding.parent_entity_id && cardIds.has(binding.parent_entity_id))
    .map(binding => {
      const document = docs.get(binding.parent_entity_id!) ?? parsePresentationDocument('');
      const node = findGeneratedBlocks(document).get(binding.entity_id) ?? null;
      const content = aspectState(
        blockContentValue(node), aspectByKey.get(aspectKey('block', binding.entity_id, 'content')),
      );
      return {
        block_id: binding.entity_id,
        card_id: binding.parent_entity_id!,
        plan_block_key: binding.plan_block_key,
        outline_node_ids: parseJson<string[]>(binding.outline_node_ids_json, []),
        block_type: blockType(node),
        component: blockComponentRef(node),
        content_mode: !node ? 'suppressed' : content.user_modified
          ? 'overridden' : binding.content_mode ?? 'auto',
        content_state: content,
        presentation_state: aspectState(
          blockPresentationValue(node),
          aspectByKey.get(aspectKey('block', binding.entity_id, 'presentation')),
        ),
        component_data_state: node?.type === 'compBlock'
          ? aspectState(
              blockComponentData(node) ?? {},
              aspectByKey.get(aspectKey('block', binding.entity_id, 'component_data')),
            )
          : null,
        last_generated_hash: aspectByKey.get(aspectKey('block', binding.entity_id, 'content'))?.last_ai_hash ?? null,
        last_outline_version: binding.last_outline_version,
      };
    });

  const managedRegions = new Set(bindings.filter(row => row.entity_type === 'region').map(row => row.entity_id));
  const managedCards = new Set(bindings.filter(row => row.entity_type === 'card').map(row => row.entity_id));
  const outlineVersion = Number(versions[0]?.seq ?? 0);
  const componentDescriptors: ComponentDescriptor[] = [];
  const excludedComponents: ExcludedComponentNote[] = [];
  for (const component of components) {
    const parsed = parsePresentationComponentSource(component.source);
    const descriptor = parsed.ok
      ? componentDescriptorFromManifest(
          component.id, parsed.manifest,
          component.origin === 'builtin' ? 'builtin' : 'user', component.version,
        )
      : null;
    if (descriptor) componentDescriptors.push(descriptor);
    else {
      excludedComponents.push({
        name: parsed.ok ? parsed.manifest.name : component.id,
        reason: COMPONENT_EXCLUDED_REASON,
      });
    }
  }
  return {
    schema_version: PRESENTATION_SCHEMA_VERSION,
    topic_id: topicId,
    outline_version: outlineVersion,
    catalog: buildPresentationCatalog(
      componentDescriptors,
      excludedComponents,
      stylePresets.map(stylePresetDescriptorFromRow),
      userTemplates.map(userTemplateDescriptorFromRow),
    ),
    state: buildCanvasPresentationState({
      topic_id: topicId,
      outline_version: outlineVersion,
      presentation_version: presentations[0]?.version ?? null,
      is_empty: regions.length === 0 && cards.length === 0,
      style_state: aspectState(
        presentations[0]?.canvas_style_json
          ? parseJson<JsonValue>(presentations[0].canvas_style_json, null) : null,
        aspectByKey.get(aspectKey('canvas', topicId, 'style')),
      ),
      regions: regionState,
      cards: cardState,
      blocks: blockState,
      unmanaged_summary: {
        free_regions: regions.filter(row => !managedRegions.has(row.id)).length,
        free_cards: cards.filter(row => !managedCards.has(row.id)).length,
        user_blocks: cards.reduce(
          (sum, card) => sum + countUserBlocks(docs.get(card.id) ?? parsePresentationDocument('')),
          0,
        ),
      },
    }),
  };
}

/** 无头侧的一整套工具依赖：六件只读工具全部本地执行，不需要 app 在跑。 */
export function createNodeToolDeps(db: SqlExecutor): McpToolDeps {
  const http = createNodeHttp(db);
  const { ports, takeEmbedFailure } = createNodeRetrievalPortsWithProbe(db, http);
  const searchBooks = createNodeSearchBooks(
    ports,
    async () => Boolean(await resolveApiKey(db)),
    takeEmbedFailure,
  );

  return {
    listBooks: () => listBooksFromDb(db),
    listTopics: () => listTopicsFromDb(db),
    listIndexStatus: () => listIndexStatusFromDb(db),
    findChunk: chunkId => findChunkFromDb(db, chunkId),
    listChapterChunks: chapterChunkId => listChapterChunksFromDb(db, chapterChunkId),
    listProjects: () => listProjectsFromDb(db),
    loadCardDocs: scope => listCardDocsFromDb(db, scope),
    findBookBySourceUrl: url => findBookBySourceUrlFromDb(db, url),
    // 大纲只读：命令层的 readOutlineTree 与 app 侧走的是同一份实现（写路径不在这儿，见 appBridge）
    readOutline: topicId => readOutlineTree(db, topicId),
    inspectCanvasPresentation: topicId => inspectCanvasPresentationFromDb(db, topicId),
    searchBooks,
  };
}
