/**
 * outline/projector.ts — 大纲 → 画布的投影器（提炼到画布 · 批 3）
 *
 * 大纲是唯一事实，画布是它的一次投影：
 *   一级议题 → 一块模板分区（canvas_regions，模板由 attrs.template 点名，见 outlineTemplates）
 *   二级观点 → 分区槽位里的一张写作卡（canvas_cards，正文由 cardContent 生成）
 *   三级材料 → 卡片正文里的展开段落（有出处时附出处行，chunk 锚还能点回原文）
 *
 * **对账式（reconcile）而不是重建**：每次都拿「大纲此刻的样子」跟「画布此刻的样子」比，
 * 缺的补、变的改、没了的删，因此幂等——同一份大纲投十次，画布还是那一份。这条纪律换来的是
 * 用户在画布上的手工调整不会被下一次 agent 修订抹掉：分区一旦建出来**位置就不再动**
 * （拖到哪儿是哪儿），槽内卡拖出来的偏移（slots_json 的 offset）与手动露出程度也一并留着。
 *
 * 与「删卡释放为自由卡」的既有口径不同：大纲卡是投影产物，**源头（观点）没了就删卡**——
 * 留着一张没人认领、下次投影又不会更新的卡，比删掉更让人困惑。用户把卡从槽里拖出来变成自由卡
 * 则视为「领养」，此后不再跟着大纲走。
 *
 * 写路径一律走 app 侧既有的 service（regions / cardDocs），落完库再看画布 store 是不是正开着
 * 同一个范围：是就让它重载一遍，画布当帧跟上；不是（画布没挂载 / 开着别的主题）就只落库。
 */
import { readOutlineTree } from '@reading/core/commands/outline';
import type { OutlineNode } from '@reading/core/outline';
import { getDb } from '@/services/db';
import { isTauri } from '@/services/env';
import { promoteTopicToProject } from '@/services/projectService';
import {
  createRegion, deleteRegion, listRegions, updateRegionParams, updateRegionSlots, updateRegionSource,
  type CanvasRegion,
} from '@/services/canvas/regions';
import {
  createCardDoc, deleteCardDoc, listCardDocs, updateCardDocContent, type CardDoc,
} from '@/services/canvas/cardDocs';
import { execWithRetry, type DbLike } from '@/services/canvas/dbUtil';
import {
  collectSlotCards, defaultParams, type ParamValues, type RawSlot, type TemplateManifest,
} from '@/services/canvas/templateEngine';
import { getManifest } from '@/services/canvas/templateRuntime';
import { scopeKey, type CanvasScope } from '@/services/canvasService';
import { useCanvasCardStore } from '@/stores/canvasCardStore';
import { useCanvasRegionStore } from '@/stores/canvasRegionStore';
import { buildClaimDocJson } from './cardContent';
import { isOutlineRegionSource, resolveOutlineTemplate } from './outlineTemplates';

/** 新分区排在最右那块的右侧留多少间距（同模板库「插到画布」的口径）。 */
const REGION_GAP = 80;
/** 拿不到模板声明尺寸时，估宽用的兜底值（只影响新分区往右排的落点）。 */
const REGION_W_FALLBACK = 900;

/**
 * 把某个主题的大纲投影到画布。幂等，失败原样抛给调用方（revise_outline 会把它翻成
 * 「内容已保存、画布没跟上」的提示，不会把已落库的那一版说成失败）。
 */
export async function projectOutline(topicId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const { snapshot } = await readOutlineTree(db, topicId);
  // 主题画布 = 主题的研究型项目（一主题一项目，幂等），与左栏点主题进来的是同一块画布
  const project = await promoteTopicToProject(topicId);
  const scope: CanvasScope = { kind: 'project', id: project.id };

  const regions = await listRegions(scope);
  const cards = await listCardDocs(scope);

  const childrenOf = (parentId: string | null, kind: OutlineNode['kind']) => snapshot.nodes
    .filter(n => n.parentId === parentId && n.kind === kind)
    .sort((a, b) => a.position - b.position);

  const issues = childrenOf(null, 'issue');
  const cardById = new Map(cards.map(c => [c.id, c]));
  const regionById = new Map(regions.map(r => [r.id, r]));
  /** 投影前「归大纲管」的卡：分区槽位里那些。用户拖出槽的卡视为已领养，不在此列。 */
  const slottedBefore = new Set<string>();
  regions.forEach(r => {
    if (!isOutlineRegionSource(r.source)) return;
    collectSlotCards(r.slots).forEach(({ cardId }) => slottedBefore.add(cardId));
  });

  const manifests = new Map<string, TemplateManifest>();
  const manifestOf = async (source: string): Promise<TemplateManifest | null> => {
    const known = manifests.get(source);
    if (known) return known;
    try {
      const manifest = await getManifest(source);
      manifests.set(source, manifest);
      return manifest;
    } catch {
      // 代码求值不出来（用户改坏了自己那块分区）：估宽走兜底值，别让整次投影停在这儿
      return null;
    }
  };

  const place = await nextRegionSpot(regions, manifestOf);
  const keptRegionIds = new Set<string>();
  const keptCardIds = new Set<string>();
  /** 待写回 outline_nodes 的映射（只写变了的那几行） */
  const mapping: MappingWrite[] = [];

  for (const issue of issues) {
    const spec = resolveOutlineTemplate(issue.attrs.template);
    const name = issue.text.trim() || '未命名议题';
    const manifest = await manifestOf(spec.source);
    const overrides = spec.paramsFrom(issue.attrs);

    let region = issue.canvasRegionId ? regionById.get(issue.canvasRegionId) : undefined;
    if (region) {
      // 已有分区：位置一个字不动（用户拖到哪儿是哪儿），只对账代码 / 名字 / 参数
      const templateChanged = region.source !== spec.source;
      if (templateChanged || region.name !== name) {
        await updateRegionSource(region.id, spec.source, name, spec.slotModel);
        region = { ...region, source: spec.source, name, slotModel: spec.slotModel };
      }
      // 换了模板才把参数打回缺省；没换就留着用户调过的值，只让议题上明写的属性覆盖对应几个键
      const base = templateChanged ? { ...(manifest ? defaultParams(manifest) : {}) } : { ...region.params };
      const params = { ...base, ...overrides };
      if (!sameParams(region.params, params)) {
        await updateRegionParams(region.id, params);
        region = { ...region, params };
      }
    } else {
      const at = place.take(manifest);
      region = await createRegion(scope, {
        source: spec.source,
        name,
        slotModel: spec.slotModel,
        x: at.x,
        y: at.y,
        params: { ...(manifest ? defaultParams(manifest) : {}), ...overrides },
        slots: [],
      });
      regionById.set(region.id, region);
    }
    keptRegionIds.add(region.id);
    if (issue.canvasRegionId !== region.id) {
      mapping.push({ nodeId: issue.id, column: 'canvas_region_id', value: region.id });
    }

    // ── 观点 → 卡片 ──────────────────────────────────────────────────────────
    const claims = childrenOf(issue.id, 'claim');
    const slots: RawSlot[] = [];
    for (const claim of claims) {
      const materials = childrenOf(claim.id, 'material');
      const title = claim.text.trim();
      const docJson = buildClaimDocJson(claim, materials);
      let card: CardDoc | undefined = claim.canvasCardId ? cardById.get(claim.canvasCardId) : undefined;
      if (!card) {
        card = await createCardDoc({ scope, x: region.x + REGION_GAP, y: region.y + REGION_GAP });
        cardById.set(card.id, card);
        await updateCardDocContent(card.id, title, docJson);
      } else if (card.title !== title || card.docJson !== docJson) {
        await updateCardDocContent(card.id, title, docJson);
      }
      keptCardIds.add(card.id);
      if (claim.canvasCardId !== card.id) {
        mapping.push({ nodeId: claim.id, column: 'canvas_card_id', value: card.id });
      }
      // 槽位 id 用观点自己的节点 id：观点不变，用户在这个槽上拖出的偏移与露出程度就一直留着
      const before = findSlot(region.slots, claim.id);
      slots.push({
        id: claim.id,
        label: spec.labelFrom(claim.attrs),
        cardId: card.id,
        ...(before?.cardId === card.id && before.offset ? { offset: { ...before.offset } } : {}),
        ...(before?.cardId === card.id && before.reveal ? { reveal: before.reveal } : {}),
      });
    }
    if (JSON.stringify(region.slots) !== JSON.stringify(slots)) {
      await updateRegionSlots(region.id, slots);
    }
  }

  // ── 大纲里删掉的东西，画布上一并收走 ────────────────────────────────────────
  for (const region of regions) {
    if (keptRegionIds.has(region.id) || !isOutlineRegionSource(region.source)) continue;
    await deleteRegion(region.id);
  }
  for (const cardId of slottedBefore) {
    if (keptCardIds.has(cardId)) continue;
    await deleteCardDoc(cardId);
  }

  await writeMapping(db, mapping);
  await refreshStores(scope);
}

/** 一块分区在画布上占多宽（含图例栏；模板代码坏了就按兜底值估）。 */
function regionWidth(manifest: TemplateManifest | null): number {
  if (!manifest) return REGION_W_FALLBACK;
  return Math.max(manifest.region.w || REGION_W_FALLBACK, REGION_W_FALLBACK / 2);
}

/**
 * 新分区往哪儿摆：排在此刻最右那块的右侧 + 80，纵向对齐最上那块——两块分区叠在一起谁也看不清。
 * 画布空着就从原点开始。同一次投影里连建几块也接着往右排。
 */
async function nextRegionSpot(
  regions: CanvasRegion[],
  manifestOf: (source: string) => Promise<TemplateManifest | null>,
): Promise<{ take: (manifest: TemplateManifest | null) => { x: number; y: number } }> {
  let x = 0;
  let y = 0;
  if (regions.length > 0) {
    let right = -Infinity;
    let top = Infinity;
    for (const region of regions) {
      right = Math.max(right, region.x + regionWidth(await manifestOf(region.source)));
      top = Math.min(top, region.y);
    }
    x = Math.round(right + REGION_GAP);
    y = Math.round(top);
  }
  return {
    take: manifest => {
      const at = { x, y };
      x = Math.round(x + regionWidth(manifest) + REGION_GAP);
      return at;
    },
  };
}

function findSlot(slots: RawSlot[], id: string): RawSlot | undefined {
  return slots.find(s => s.id === id);
}

function sameParams(a: ParamValues, b: ParamValues): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => a[k] === b[k]);
}

/**
 * 一行映射写回。列名取自这个闭合集合而不是外来字符串——按 id 拼 SQL 的地方一律走白名单
 * （同 dbUtil 的 SCOPE_COL 口径）。
 */
interface MappingWrite {
  nodeId: string;
  column: 'canvas_region_id' | 'canvas_card_id';
  value: string;
}

/** 映射写回 outline_nodes 的两列（画布是投影，映射是画布这一侧的事实，不进版本快照）。 */
async function writeMapping(db: DbLike, mapping: MappingWrite[]): Promise<void> {
  for (const row of mapping) {
    const column = row.column === 'canvas_region_id' ? 'canvas_region_id' : 'canvas_card_id';
    await execWithRetry(
      db, `UPDATE outline_nodes SET ${column} = ?, updated_at = ? WHERE id = ?`, [row.value, Date.now(), row.nodeId],
    );
  }
}

/**
 * 让画布当帧跟上：两个 store 各自只在「正开着这个范围」时才重载——画布没挂载、或开着别的
 * 主题时装一批别处的卡片进去，就是串场。卡片先于分区重载：分区渲染要拿槽内卡的标题列图例。
 */
async function refreshStores(scope: CanvasScope): Promise<void> {
  const key = scopeKey(scope);
  const cardStore = useCanvasCardStore.getState();
  if (cardStore.loadedScopeKey === key) await cardStore.loadCards(scope);
  const regionStore = useCanvasRegionStore.getState();
  if (regionStore.loadedScopeKey === key) await regionStore.loadRegions(scope);
}
