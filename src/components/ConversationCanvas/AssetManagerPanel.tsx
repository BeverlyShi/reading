/**
 * AssetManagerPanel.tsx — 「我的资产」面板（画布资产 V2 · 面板合并）
 *
 * 画布工具行原来摆着四个入口（组件库 / 模板库 / 资产审核 / 我的资产），做的其实是同一件事的
 * 四个切面。这里合成一个面板、四个 tab：**风格 / 卡片组件 / 模板 / 审核**——前三个是资产
 * 目录（看、改名、删除、恢复、模板还能应用到画布），末一个是 AI 送审的队列与那三个裁定。
 *
 * 两处口径写在 services/presentation/assetInventory.ts 的文件头，这里只是它的界面：
 * **删除只禁后续选择**（画布上已插入的是快照，一个像素都不会变，删了还能恢复），
 * **改名不产生新版本**。裁定的口径在 services/presentation/assetDrafts.ts：面板只签票据
 * 不发布，发布是 AI 拿着 approval_token 回来做的事。
 *
 * 预览走的还是资产真正上画布那一套：组件拼沙箱 srcdoc（禁网 CSP 同 CompBlockNode），
 * 模板跑一遍 layout + skin，样式预设把生效的变量摆成色板 + 一块样例卡。
 *
 * 审核那一栏的预览是**可交互**的（批 3）：模板能就地加 / 减条目（走画布上真实的 slotOps，
 * 只改内存不落库），组件按说明书默认值渲染，两者都能一键塞长文看布局破不破；样式预设摆一块
 * 迷你画布——底色、卡片、标题、正文全走预设注进来的变量，能与原样式来回对比。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Package } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useAssetReviewStore, type AssetPanelTab } from '@/stores/assetReviewStore';
import { useCanvasRegionStore } from '@/stores/canvasRegionStore';
import {
  deleteCanvasAsset, listCanvasAssets, renameCanvasAsset, restoreCanvasAsset,
  type AssetInventoryItem,
} from '@/services/presentation/assetInventory';
import {
  resolveDraftReview, type AssetReviewDraft, type ReviewDecision,
} from '@/services/presentation/assetDrafts';
import {
  buildComponentSrcdoc, defaultsOf, parseComponent, type ComponentField,
} from '@/services/canvas/componentManifest';
import {
  SECONDARY_W, seedSlots, slotOps, type RawSlot, type SlotModel,
} from '@/services/canvas/templateEngine';
import { getManifest, render } from '@/services/canvas/templateRuntime';
import type { CanvasScope } from '@/services/canvas/types';
import { readCanvasTokens } from './canvasTokens';

/** 审核 tab 里模板预览框的高度：够看清骨架，又不至于把面板撑破 */
const PREVIEW_H = 280;
/** 资产卡片里那块缩略预览的高度（一屏能摆下三列卡片） */
const CARD_PREVIEW_H = 120;
/** 「去审核」跳过去之后高亮多久 */
const FLASH_MS = 1600;

/** 新区域摆在视口中央时，从中心往上让出多少（让标题条与前几个槽位一起进视野） */
const INSERT_TOP_LIFT = 260;
/** 已有区域时，新区域摆在最右那块的右侧留多少间距 */
const INSERT_GAP = 80;

/** 「填长文本」塞的那段假文：长到足以把没做换行 / 截断的布局撑破 */
const LONG_TEXT = '这一条特意写得很长，用来看看排版会不会被撑破：'
  + '当一段中文没有空格可断、又恰好落在窄槽位里时，溢出、重叠、把相邻的方块顶走都可能发生，'
  + '所以审核时值得先按这个开关看一眼再决定要不要放行。';

/** 预览里槽位最多加到多少条（再多也说明不了别的问题，只会把预览框撑得看不清） */
const MAX_PREVIEW_SLOTS = 12;

/** 样式预设的迷你画布里摆的那几张假卡（同 demo 的三张：结论 / 数据 / 下一步） */
const MINI_CARDS = [
  { tag: '结论', title: '论点：工具面板要少而准', body: '四个入口合并成一个，用户不必记住哪个功能藏在哪块。' },
  { tag: '数据', title: '证据：入口使用分布', body: '组件库与模板库的列表功能与「我的资产」完全重叠。' },
  { tag: '下一步', title: '行动：统一审核入口', body: '所有 AI 生成资产在同一处过目，通过即发布。' },
];

const TABS: Array<{ key: AssetPanelTab; label: string; hint: string }> = [
  { key: 'style_preset', label: '风格', hint: 'AI 造的画布风格预设，审核通过后可以套到画布上。' },
  { key: 'component', label: '卡片组件', hint: '组件是卡片里的原子块，插进卡片后按数据渲染。' },
  { key: 'template', label: '模板', hint: '模板应用到画布上会长出一块区域，槽位之后还能继续增减。' },
  { key: 'review', label: '审核', hint: '' },
];

const KIND_LABEL = { style_preset: '风格预设', template: '模板', component: '卡片组件' } as const;

const STATUS_LABEL: Record<string, string> = {
  published: '已发布',
  retired: '已退役',
  draft: '草稿',
  validated: '已校验',
  previewed: '已预览',
  needs_user_review: '待审核',
  rejected: '已放弃',
};

/** 徽标配色：已发布绿 / 待审核橙 / 退役与放弃灰 / 其余中性（同 demo 的口径） */
const STATUS_TONE: Record<string, string> = {
  published: 'ok',
  needs_user_review: 'pending',
  retired: 'off',
  rejected: 'off',
};

function timeLabel(at: number): string {
  return new Date(at).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

/** 内容哈希只给短串：用户核对「面板上这一版和 AI 说的是不是同一版」够用了 */
function hashLabel(hash: string): string {
  return hash.slice(-8);
}

function statusLabel(item: AssetInventoryItem): string {
  return STATUS_LABEL[item.status] ?? item.status;
}

/** 默认值本身是个 JSON 数组的字段（列表类组件常见）逐项换文，其余按纯文本处理 */
function parseList(raw: string): unknown[] | null {
  const text = raw.trim();
  if (!text.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) && parsed.length ? parsed : null;
  } catch {
    return null;
  }
}

function longValue(raw: string): string {
  const list = parseList(raw);
  if (list) {
    return JSON.stringify(list.map(item => (typeof item === 'string' ? LONG_TEXT : item)));
  }
  return raw ? LONG_TEXT : raw;
}

/** 组件的预览数据：默认值就是说明书里写的那份，开了长文本才把文本字段换掉。 */
export function buildPreviewData(fields: ComponentField[], longText: boolean): Record<string, string> {
  const data = defaultsOf(fields);
  if (!longText) return data;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) out[key] = longValue(value);
  return out;
}

/** 预览里新槽位的 id：只在这份内存数组里有意义，与库里的槽位不相干 */
let previewSlotSeq = 0;
const nextPreviewSlotId = () => `p${++previewSlotSeq}`;

/** 连子树一起数：树型模板加的是顶层同级，但「几条」说的是整棵树。 */
function countSlots(raw: RawSlot[]): number {
  return raw.reduce((n, slot) => n + 1 + (slot.children ? countSlots(slot.children) : 0), 0);
}

function allSlotIds(raw: RawSlot[]): string[] {
  return raw.flatMap(slot => [slot.id, ...(slot.children ? allSlotIds(slot.children) : [])]);
}

/** grid 的行列数不单独存，跟 toRegionInput 一样按槽位的 cell 推。 */
function gridSize(raw: RawSlot[]): { rows: number; cols: number } {
  let rows = 1;
  let cols = 1;
  raw.forEach(slot => {
    if (!slot.cell) return;
    rows = Math.max(rows, slot.cell.row + 1);
    cols = Math.max(cols, slot.cell.col + 1);
  });
  return { rows, cols };
}

/** 加一条：列表 / 树追加同级到末尾，网格加一整行——都走画布上那套 slotOps。 */
function addPreviewSlot(raw: RawSlot[], model: SlotModel): RawSlot[] {
  if (model === 'grid') {
    const { rows, cols } = gridSize(raw);
    return slotOps.addRow(raw, rows, cols, nextPreviewSlotId).slots;
  }
  const last = raw[raw.length - 1];
  if (!last) return raw;
  return model === 'tree'
    ? slotOps.addSibling(raw, last.id, nextPreviewSlotId)
    : slotOps.insertAfter(raw, last.id, nextPreviewSlotId);
}

/** 减一条：网格退掉最后一行，其余删末尾那条（树型连子树一起走，同画布上的删除）。 */
function removePreviewSlot(raw: RawSlot[], model: SlotModel): RawSlot[] {
  if (model === 'grid') {
    const { rows } = gridSize(raw);
    return raw
      .filter(slot => slot.cell?.row === rows - 1)
      .reduce((acc, slot) => slotOps.remove(acc, slot.id), raw);
  }
  const last = raw[raw.length - 1];
  return last ? slotOps.remove(raw, last.id) : raw;
}

/** 最少留一条：网格按行算，其余按顶层条目算 */
function canRemovePreviewSlot(raw: RawSlot[], model: SlotModel): boolean {
  return model === 'grid' ? gridSize(raw).rows > 1 : raw.length > 1;
}

function fillLongLabels(raw: RawSlot[]): RawSlot[] {
  return allSlotIds(raw).reduce((acc, id) => slotOps.setLabel(acc, id, LONG_TEXT), raw);
}

export function AssetManagerPanel({ open, onOpenChange, scope, getInsertPoint }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 模板「应用」插到哪块画布上；缺省（画布外的入口）时应用不可用 */
  scope?: CanvasScope;
  /** 视口中央的画布坐标，由画布提供（面板自己算不出镜头） */
  getInsertPoint?: () => { x: number; y: number };
}) {
  const tab = useAssetReviewStore(s => s.tab);
  const setTab = useAssetReviewStore(s => s.setTab);
  const drafts = useAssetReviewStore(s => s.drafts);
  const refreshDrafts = useAssetReviewStore(s => s.refresh);
  const addRegionFromSource = useCanvasRegionStore(s => s.addRegionFromSource);

  const [items, setItems] = useState<AssetInventoryItem[]>([]);
  const [error, setError] = useState('');
  const [approved, setApproved] = useState('');
  const [pickedDraftId, setPickedDraftId] = useState<string | null>(null);
  // 「去审核」跳过去之后短暂高亮那一条，让用户看见自己落在哪儿
  const [flashId, setFlashId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setItems(await listCanvasAssets());
      setError('');
    } catch (err) {
      setError(`读取资产失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void reload();
    void refreshDrafts();
  }, [open, reload, refreshDrafts]);

  useEffect(() => {
    if (!flashId) return;
    const timer = window.setTimeout(() => setFlashId(null), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flashId]);

  const shown = useMemo(
    () => (tab === 'review' ? [] : items.filter(item => item.kind === tab)),
    [items, tab],
  );

  const handleGoReview = (draftId: string) => {
    setPickedDraftId(draftId);
    setFlashId(draftId);
    setTab('review');
  };

  /**
   * 模板「应用」：首块放视口中央，之后的排到最右那块的右侧——两块区域叠在一起谁也看不清。
   * 插入即快照，与库里的记录不再有关系（库里改了删了都影响不到它）。搬自旧模板库面板。
   */
  const handleApply = async (item: AssetInventoryItem) => {
    if (!scope) throw new Error('先打开一块画布，再把模板应用上去');
    const res = await render(item.source, { tokens: readCanvasTokens() });
    const regions = useCanvasRegionStore.getState().regions;
    const center = getInsertPoint?.() ?? { x: 0, y: 0 };
    const docWidth = res.size.w + (res.manifest.hasSecondary ? SECONDARY_W : 0);
    let at = { x: Math.round(center.x - docWidth / 2), y: Math.round(center.y - INSERT_TOP_LIFT) };
    if (regions.length > 0) {
      let maxRight = -Infinity;
      let minTop = Infinity;
      regions.forEach(r => {
        const w = (r.render?.size.w ?? 0) + (r.render?.manifest.hasSecondary ? SECONDARY_W : 0);
        maxRight = Math.max(maxRight, r.x + w);
        minTop = Math.min(minTop, r.y);
      });
      at = { x: Math.round(maxRight + INSERT_GAP), y: Math.round(minTop) };
    }
    await addRegionFromSource(scope, item.source, at);
    onOpenChange(false);
  };

  const handleResolved = async (draft: AssetReviewDraft, decision: ReviewDecision) => {
    setApproved(decision === 'approve' ? draft.name : '');
    setPickedDraftId(null);
    await refreshDrafts();
    await reload();
  };

  const hint = TABS.find(t => t.key === tab)?.hint ?? '';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 rounded-2xl p-5 sm:max-w-[960px]">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">我的资产</DialogTitle>
        </DialogHeader>

        <div className="asset-tabs">
          {TABS.map(item => (
            <button
              key={item.key}
              type="button"
              data-testid={`asset-tab-${item.key}`}
              className={`asset-tab${tab === item.key ? ' picked' : ''}`}
              onClick={() => setTab(item.key)}
            >
              {item.label}
              {item.key === 'review' && drafts.length > 0 && (
                <span className="asset-tab-dot">{drafts.length}</span>
              )}
            </button>
          ))}
        </div>

        {error && <div className="asset-review-error">{error}</div>}

        {tab === 'review' ? (
          <ReviewTab
            drafts={drafts}
            approved={approved}
            pickedDraftId={pickedDraftId}
            flashId={flashId}
            onPick={setPickedDraftId}
            onResolved={handleResolved}
          />
        ) : (
          <div className="asset-grid-wrap">
            <div className="asset-review-preview-label">{hint}</div>
            {shown.length === 0 ? (
              <div className="asset-review-empty">
                这一类还没有东西。让 AI 造一个，审核通过之后就会列在这儿。
              </div>
            ) : (
              <div className="asset-grid">
                {shown.map(item => (
                  <AssetCard
                    key={item.key}
                    item={item}
                    canApply={!!scope}
                    onChanged={() => void reload()}
                    onGoReview={handleGoReview}
                    onApply={handleApply}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 一张资产卡：状态徽标 + 预览 + 悬停才露出来的改名 / 删除 / 恢复 */
function AssetCard({ item, canApply, onChanged, onGoReview, onApply }: {
  item: AssetInventoryItem;
  canApply: boolean;
  onChanged: () => void;
  onGoReview: (draftId: string) => void;
  onApply: (item: AssetInventoryItem) => Promise<void>;
}) {
  const [name, setName] = useState(item.name);
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await run();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const retired = item.status === 'retired';
  const dim = retired || item.status === 'rejected';
  const tone = STATUS_TONE[item.status] ?? 'plain';

  return (
    <div
      data-testid="asset-card"
      className={`asset-card${dim ? ' dim' : ''}${confirming ? ' confirming' : ''}`}
    >
      <div className="asset-card-top">
        {renaming ? (
          <input
            className="asset-manager-name"
            value={name}
            disabled={busy}
            onChange={e => setName(e.target.value)}
            spellCheck={false}
            autoFocus
          />
        ) : (
          <span className="asset-card-name">{item.name}</span>
        )}
        <span className={`asset-badge ${tone}`}>{statusLabel(item)}</span>
      </div>

      {item.kind === 'style_preset'
        ? <StylePresetPreview tokens={item.tokens} />
        : item.kind === 'component'
          ? <ComponentPreview code={item.source} height={CARD_PREVIEW_H} />
          : (
            <div className="asset-review-preview">
              <TemplateSkinBox code={item.source} height={CARD_PREVIEW_H} />
            </div>
          )}

      <div className="asset-card-meta">
        {item.description ? `${item.description} · ` : ''}
        {KIND_LABEL[item.kind]}
        {item.version === null ? '' : ` · v${item.version}`} · {timeLabel(item.updatedAt)}
      </div>

      {error && <div className="asset-review-error">{error}</div>}

      {confirming ? (
        <div className="asset-card-confirm">
          <span>删除「{item.name}」？会置为「已退役」，随时可以恢复。</span>
          <div className="asset-card-foot">
            <span className="asset-card-spacer" />
            <Button variant="ghost" size="sm" className="rounded-lg" onClick={() => setConfirming(false)}>
              取消
            </Button>
            <Button
              variant="destructive" size="sm" className="rounded-lg"
              data-testid="asset-manager-delete-confirm"
              disabled={busy}
              onClick={() => void act(async () => {
                await deleteCanvasAsset(item);
                setConfirming(false);
              })}
            >
              删除
            </Button>
          </div>
        </div>
      ) : renaming ? (
        <div className="asset-card-foot">
          <span className="asset-card-spacer" />
          <Button variant="ghost" size="sm" className="rounded-lg" onClick={() => { setRenaming(false); setName(item.name); }}>
            取消
          </Button>
          <Button
            size="sm" className="rounded-lg"
            data-testid="asset-manager-rename"
            disabled={busy || !name.trim() || name.trim() === item.name}
            title="只改名字，不产生新版本"
            onClick={() => void act(async () => {
              await renameCanvasAsset(item, name);
              setRenaming(false);
            })}
          >
            保存
          </Button>
        </div>
      ) : (
        <div className="asset-card-foot">
          {item.draftId && item.status === 'needs_user_review' && (
            <Button
              variant="outline" size="sm" className="rounded-lg"
              data-testid="asset-manager-goreview"
              title="跳到审核 tab 裁定这一份"
              onClick={() => onGoReview(item.draftId as string)}
            >
              去审核
            </Button>
          )}
          {item.kind === 'template' && !item.draftId && !retired && (
            <Button
              size="sm" className="rounded-lg"
              data-testid="asset-manager-apply"
              disabled={busy || !canApply}
              title={canApply ? '在画布上长出一块模板区域' : '先打开一块画布'}
              onClick={() => void act(() => onApply(item))}
            >
              应用
            </Button>
          )}
          <span className="asset-card-spacer" />
          {!item.draftId && !retired && (
            <Button
              variant="ghost" size="sm" className="rounded-lg asset-card-hover-only"
              data-testid="asset-manager-rename-open"
              disabled={busy}
              onClick={() => { setRenaming(true); setError(''); }}
            >
              改名
            </Button>
          )}
          {retired ? (
            <Button
              variant="outline" size="sm" className="rounded-lg asset-card-hover-only"
              data-testid="asset-manager-restore"
              disabled={busy}
              title="放回在册，以后又能选到它了"
              onClick={() => void act(() => restoreCanvasAsset(item))}
            >
              恢复
            </Button>
          ) : (
            <Button
              variant="ghost" size="sm" className="rounded-lg asset-card-hover-only asset-card-danger"
              data-testid="asset-manager-delete"
              disabled={busy}
              title={item.draftId
                ? '把这份草稿从待发布列表里删掉'
                : '以后选不到它了；画布上已经用着它的地方照常不变'}
              onClick={() => { setConfirming(true); setError(''); }}
            >
              删除
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** 审核 tab：左边是待裁定的队列，右边是预览 + 三个裁定（原资产审核面板整体搬过来） */
function ReviewTab({ drafts, approved, pickedDraftId, flashId, onPick, onResolved }: {
  drafts: AssetReviewDraft[];
  approved: string;
  pickedDraftId: string | null;
  flashId: string | null;
  onPick: (draftId: string) => void;
  onResolved: (draft: AssetReviewDraft, decision: ReviewDecision) => Promise<void>;
}) {
  // 选中的那份被裁定掉（或队列变了）就自动落到队首，别让右栏空着
  const picked = drafts.find(draft => draft.draftId === pickedDraftId) ?? drafts[0] ?? null;

  return (
    <div className="asset-review-grid">
      <div className="asset-review-list">
        {drafts.length === 0 ? (
          <div className="asset-review-empty">
            没有待审的资产。AI 造出风格预设 / 模板 / 组件并送审后，会自动出现在这里。
          </div>
        ) : drafts.map(draft => (
          <div
            key={draft.draftId}
            data-testid="asset-review-row"
            className={`asset-review-row${picked?.draftId === draft.draftId ? ' picked' : ''}${
              flashId === draft.draftId ? ' flash' : ''}`}
            onClick={() => onPick(draft.draftId)}
          >
            <span className="asset-review-row-meta">
              <span className="asset-review-row-name">{draft.name}</span>
              <span className="asset-review-row-sub">
                {KIND_LABEL[draft.assetKind]} · {timeLabel(draft.updatedAt)}
              </span>
            </span>
          </div>
        ))}
      </div>

      <div className="asset-review-detail">
        {approved && (
          <div className="asset-review-tip">
            已批准「{approved}」。回到对话里让 AI 发布它——凭证一次性，AI 再改内容就得重新送审。
          </div>
        )}
        {picked ? (
          <DraftReview
            key={picked.draftId}
            draft={picked}
            onResolved={decision => void onResolved(picked, decision)}
          />
        ) : (
          <div className="asset-review-empty">
            AI 造的资产要在你的机器上真跑，所以只能由你点头。送审的风格 / 模板 / 组件会排在左边。
          </div>
        )}
      </div>
    </div>
  );
}

/** 一份草稿的预览与裁定 */
function DraftReview({ draft, onResolved }: {
  draft: AssetReviewDraft;
  onResolved: (decision: ReviewDecision) => void;
}) {
  // 长文本开关模板与组件共用一个：审核时问的是同一件事——布局撑不撑得住
  const [longText, setLongText] = useState(false);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const decide = async (decision: ReviewDecision) => {
    setBusy(true);
    setError('');
    try {
      await resolveDraftReview(draft.draftId, decision, decision === 'request_changes' ? note : '');
      onResolved(decision);
    } catch (err) {
      setError(`裁定失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="asset-review-head">
        <span className="asset-review-title">{draft.name}</span>
        <span className="asset-review-sub">
          {KIND_LABEL[draft.assetKind]} · 内容 {hashLabel(draft.contentHash)} · {timeLabel(draft.updatedAt)}
        </span>
      </div>

      {draft.assetKind === 'style_preset'
        ? <StylePresetReviewPreview draft={draft} />
        : draft.assetKind === 'component'
          ? <ComponentReviewPreview draft={draft} longText={longText} onLongText={setLongText} />
          : <TemplateReviewPreview draft={draft} longText={longText} onLongText={setLongText} />}

      {draft.validation.issues.length > 0 && (
        <div className="asset-review-issues">
          {draft.validation.issues.map((item, index) => (
            <div key={`${item.path}-${index}`} className="asset-review-issue">
              <span className="asset-review-issue-kind">{item.kind}</span>
              {item.path}：{item.message}
            </div>
          ))}
        </div>
      )}

      {draft.code && (
        <details className="asset-review-source">
          <summary>查看源码（{draft.code.length} 字符）</summary>
          <pre>{draft.code}</pre>
        </details>
      )}

      {error && <div className="asset-review-error">{error}</div>}

      {asking ? (
        <div className="asset-review-ask">
          <textarea
            className="asset-review-note"
            placeholder="要改什么？写清楚一点，AI 会照着这句话改（比如：数字太小看不清，列表超过 8 条时排版乱了）"
            value={note}
            onChange={e => setNote(e.target.value)}
            autoFocus
          />
          <div className="flex items-center gap-2">
            <Button
              size="sm" className="rounded-lg"
              disabled={busy || !note.trim()}
              onClick={() => void decide('request_changes')}
            >
              发出修改意见
            </Button>
            <Button variant="ghost" size="sm" className="rounded-lg" onClick={() => setAsking(false)}>
              取消
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <Button
            size="sm" className="rounded-lg"
            data-testid="asset-review-approve"
            disabled={busy}
            title="签发一次性凭证，回到对话里让 AI 发布"
            onClick={() => void decide('approve')}
          >
            批准发布
          </Button>
          <Button
            variant="outline" size="sm" className="rounded-lg"
            disabled={busy}
            title="打回草稿并留一句意见"
            onClick={() => { setAsking(true); setError(''); }}
          >
            要求修改
          </Button>
          <Button
            variant="ghost" size="sm" className="rounded-lg"
            disabled={busy}
            title="放弃这份草稿（终态，AI 不会再送审同一份）"
            onClick={() => void decide('reject')}
          >
            放弃
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * 风格预设的审核预览：一块迷你画布。预设的 token 作为内联变量写在预览容器上，里面的底色、
 * 卡片、标题、正文、边框全走 `var(--canvas-*)`——预设没覆盖到的那些自然回落当前默认值，
 * 所见即所得的口径与画布上一致（画布那层注在工作台列上，见 CanvasWorkspacePage）。
 * 「对比原样式」= 把这层变量摘掉，同一块预览立刻退回默认值。
 */
function StylePresetReviewPreview({ draft }: { draft: AssetReviewDraft }) {
  const [applied, setApplied] = useState(true);
  return (
    <div className="asset-review-preview">
      <div className="asset-review-preview-bar">
        <span className="asset-review-preview-label">全局所见即所得 · 画布底色与卡片一起跟着预设变</span>
        <button
          type="button"
          role="switch"
          aria-checked={!applied}
          data-testid="asset-review-style-compare"
          className={`asset-review-pill${applied ? '' : ' on'}`}
          title="摘掉这份预设，看同一块预览的原样式"
          onClick={() => setApplied(v => !v)}
        >
          对比原样式
        </button>
      </div>
      <div
        className="asset-mini-canvas"
        data-testid="asset-mini-canvas"
        style={(applied ? draft.tokens : {}) as CSSProperties}
      >
        {MINI_CARDS.map(card => (
          <div key={card.tag} className="asset-mini-card">
            <span className="asset-mini-tag">{card.tag}</span>
            <span className="asset-mini-title">{card.title}</span>
            <span className="asset-mini-body">{card.body}</span>
          </div>
        ))}
      </div>
      <div className="asset-style-review">
        {draft.description && <div className="asset-review-sub">{draft.description}</div>}
        <StylePresetPreview tokens={draft.tokens} />
      </div>
    </div>
  );
}

/** 风格预设没有可执行代码：色值摆成色板，再拿生效的变量拼一块样例卡 */
function StylePresetPreview({ tokens }: { tokens: Record<string, string> }) {
  const colors = useMemo(
    () => Object.entries(tokens).filter(([, value]) => /^(#|rgb|hsl|oklch|color-mix)/.test(value.trim())),
    [tokens],
  );
  if (Object.keys(tokens).length === 0) {
    return <div className="asset-review-empty">这份预设没有覆盖任何画布变量。</div>;
  }
  return (
    <div className="asset-style-preview">
      <div className="asset-swatches">
        {colors.map(([name, value]) => (
          <span key={name} className="asset-swatch" style={{ background: value }} title={`${name} ${value}`} />
        ))}
      </div>
      <div
        className="asset-style-sample"
        style={{
          background: tokens['--canvas-node'],
          color: tokens['--canvas-body'],
          borderColor: tokens['--canvas-node-bd'],
          fontFamily: tokens['--canvas-font-body'],
        }}
      >
        <span
          className="asset-style-sample-title"
          style={{ color: tokens['--canvas-title'], fontFamily: tokens['--canvas-font-title'] }}
        >
          标题：观点的骨架
        </span>
        正文示例：字体与配色在此一并呈现。
      </div>
    </div>
  );
}

/** 组件预览：真沙箱、说明书里的默认值（同审核里的「典型」档） */
function ComponentPreview({ code, height }: { code: string; height: number }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const parsed = useMemo(() => parseComponent(code), [code]);
  const srcdoc = useMemo(() => (parsed.ok
    ? buildComponentSrcdoc(parsed.body, defaultsOf(parsed.manifest.fields), readCanvasTokens())
    : ''), [parsed]);

  // srcdoc 走 JS property（同 CompBlockNode 的理由：属性写法不保证触发重新加载）
  useEffect(() => {
    const frame = frameRef.current;
    if (frame && srcdoc) frame.srcdoc = srcdoc;
  }, [srcdoc]);

  if (!parsed.ok) {
    return <div className="asset-review-error">这段组件代码解析不通，没法预览：{parsed.error}</div>;
  }
  return (
    <div className="asset-review-preview asset-card-preview" style={{ height }}>
      <iframe
        ref={frameRef}
        className="asset-review-frame"
        sandbox="allow-scripts"
        scrolling="no"
        title="组件预览"
        style={{ height: parsed.manifest.height }}
      />
    </div>
  );
}

/**
 * 模板预览：跑一遍布局，等比缩进框里（外面那圈框由调用方给）。
 * rawSlots 缺省即模板自带的样例槽位；审核那栏传的是用户就地增减过的那一份。
 */
function TemplateSkinBox({ code, height, rawSlots }: {
  code: string;
  height: number;
  rawSlots?: RawSlot[];
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [skin, setSkin] = useState<{ doc: string; w: number; h: number } | null>(null);
  const [error, setError] = useState('');
  const [boxW, setBoxW] = useState(0);

  const measureBox = useCallback((el: HTMLDivElement | null) => {
    if (el) setBoxW(el.clientWidth);
  }, []);

  useEffect(() => {
    let cancelled = false;
    render(code, { tokens: readCanvasTokens(), ...(rawSlots ? { rawSlots } : {}) })
      .then(res => {
        if (cancelled) return;
        setError('');
        setSkin({
          doc: res.skinDoc,
          w: res.size.w + (res.manifest.hasSecondary ? SECONDARY_W : 0),
          h: res.size.h,
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSkin(null);
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => { cancelled = true; };
  }, [code, rawSlots]);

  useEffect(() => {
    const frame = frameRef.current;
    if (frame && skin) frame.srcdoc = skin.doc;
  }, [skin]);

  if (error) return <div className="asset-review-error">这段模板代码跑不起来，没法预览：{error}</div>;
  if (!skin) return <div className="asset-review-empty">正在渲染预览…</div>;

  const scale = boxW ? Math.min(boxW / skin.w, height / skin.h, 1) : 1;
  return (
    <div className="asset-review-preview-box" ref={measureBox} style={{ height }}>
      <iframe
        ref={frameRef}
        className="asset-review-skin-frame"
        sandbox=""
        scrolling="no"
        title="模板预览"
        style={{ width: skin.w, height: skin.h, transform: `scale(${scale})`, transformOrigin: '0 0' }}
      />
    </div>
  );
}

/** 「填长文本」开关：模板与组件共用一个（问的是同一件事——布局撑不撑得住） */
function LongTextSwitch({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      data-testid="asset-review-longtext"
      className={`asset-review-pill${on ? ' on' : ''}`}
      title="塞一段超长中文，看排版会不会被撑破"
      onClick={onToggle}
    >
      填长文本
    </button>
  );
}

/** 组件的审核预览：原子块没有档位可切，按说明书的默认值渲染一份，只多一个长文本开关 */
function ComponentReviewPreview({ draft, longText, onLongText }: {
  draft: AssetReviewDraft;
  longText: boolean;
  onLongText: (on: boolean) => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const parsed = useMemo(() => parseComponent(draft.code), [draft.code]);
  const srcdoc = useMemo(() => (parsed.ok
    ? buildComponentSrcdoc(
      parsed.body, buildPreviewData(parsed.manifest.fields, longText), readCanvasTokens(),
    )
    : ''), [parsed, longText]);

  useEffect(() => {
    const frame = frameRef.current;
    if (frame && srcdoc) frame.srcdoc = srcdoc;
  }, [srcdoc]);

  if (!parsed.ok) {
    return <div className="asset-review-error">这段组件代码解析不通，没法预览：{parsed.error}</div>;
  }

  return (
    <div className="asset-review-preview">
      <div className="asset-review-preview-bar">
        <span className="asset-review-preview-label">组件为原子块，按默认数据渲染</span>
        <LongTextSwitch on={longText} onToggle={() => onLongText(!longText)} />
      </div>
      <iframe
        ref={frameRef}
        className="asset-review-frame"
        sandbox="allow-scripts"
        scrolling="no"
        title="组件预览"
        style={{ height: parsed.manifest.height }}
      />
    </div>
  );
}

/**
 * 模板的审核预览：从说明书的 initialSlots 现搭一套槽位，跑一遍完整布局。加 / 减一条走的是
 * 画布上真实的那套 slotOps（列表与树追加同级到末尾，网格按行增减），只改内存里这份数组，
 * 不落库——审的是「这个模板伸缩起来会不会散架」。
 */
function TemplateReviewPreview({ draft, longText, onLongText }: {
  draft: AssetReviewDraft;
  longText: boolean;
  onLongText: (on: boolean) => void;
}) {
  const [slots, setSlots] = useState<RawSlot[]>([]);
  const [model, setModel] = useState<SlotModel>('list');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getManifest(draft.code)
      .then(manifest => {
        if (cancelled) return;
        setModel(manifest.slotModel);
        setSlots(seedSlots(manifest.initialSlots, nextPreviewSlotId));
        setError('');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => { cancelled = true; };
  }, [draft.code]);

  // 长文本只改渲染用的那一份：关掉开关立刻回到模板自带的标签
  const shownSlots = useMemo(() => (longText ? fillLongLabels(slots) : slots), [slots, longText]);
  const count = countSlots(slots);

  if (error) {
    return <div className="asset-review-error">这段模板代码跑不起来，没法预览：{error}</div>;
  }

  return (
    <div className="asset-review-preview">
      <div className="asset-review-preview-bar">
        <span className="asset-review-preview-label">骨架预览 · 增减条目走画布上真实的槽位操作</span>
        <button
          type="button"
          data-testid="asset-review-slot-minus"
          className="asset-review-pill"
          disabled={!canRemovePreviewSlot(slots, model)}
          onClick={() => setSlots(removePreviewSlot(slots, model))}
        >
          － 减一条
        </button>
        <button
          type="button"
          data-testid="asset-review-slot-plus"
          className="asset-review-pill"
          disabled={count >= MAX_PREVIEW_SLOTS || slots.length === 0}
          onClick={() => setSlots(addPreviewSlot(slots, model))}
        >
          ＋ 加一条
        </button>
        <span className="asset-review-preview-label" data-testid="asset-review-slot-count">
          当前 {count} 条
        </span>
        <LongTextSwitch on={longText} onToggle={() => onLongText(!longText)} />
      </div>
      <TemplateSkinBox code={draft.code} height={PREVIEW_H} rawSlots={shownSlots} />
    </div>
  );
}

/**
 * 画布右上工具行的「我的资产」入口。开关状态放 store 而不是组件里——送审那一刻要从
 * services 侧把面板掀开（openForReview 会一并切到审核 tab）。
 */
export function AssetManagerEntry({ scope, getInsertPoint }: {
  scope?: CanvasScope;
  getInsertPoint?: () => { x: number; y: number };
} = {}) {
  const open = useAssetReviewStore(s => s.open);
  const setOpen = useAssetReviewStore(s => s.setOpen);
  const refresh = useAssetReviewStore(s => s.refresh);
  const pending = useAssetReviewStore(s => s.drafts.length);

  useEffect(() => { void refresh(); }, [refresh]);

  return (
    <>
      <button
        type="button"
        data-testid="asset-manager-entry"
        title="风格 / 卡片组件 / 模板，以及 AI 送来待审的那些"
        onClick={() => setOpen(true)}
        className="relative flex items-center gap-1.5 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm backdrop-blur transition-colors hover:bg-accent"
      >
        <Package className="h-3.5 w-3.5" strokeWidth={1.75} /> 我的资产
        {pending > 0 && <span className="asset-review-badge">{pending}</span>}
      </button>
      <AssetManagerPanel
        open={open}
        onOpenChange={setOpen}
        scope={scope}
        getInsertPoint={getInsertPoint}
      />
    </>
  );
}
