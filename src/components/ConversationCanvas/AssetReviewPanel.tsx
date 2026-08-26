/**
 * AssetReviewPanel.tsx — 资产审核面板（画布资产 V2.2 · 批 6）
 *
 * 代码资产的那道人肉闸门。AI 造出一个模板 / 组件，preview_canvas_asset_draft 只做试渲染冒烟，
 * 之后就把草稿摆到这里：**代码要在用户自己机器上跑，只能由人点头**。
 *
 * 用户在这里做三件事之一：批准（签发一次性 approval_token，AI 拿着它才发得出去）、
 * 要求修改（打回草稿并留一句意见，AI 用 inspect_canvas_asset_review 读得到）、放弃（终态）。
 * 面板不发布——发布是 AI 带着票据回来做的事，两边的权责分得清清楚楚。
 *
 * 预览走的就是资产真正上画布时那一套：组件拼沙箱 srcdoc（禁网 CSP 同 CompBlockNode），
 * 模板跑一遍 layout + skin（同模板库面板）。组件另给三档测试数据——默认值好看不代表
 * 数据少了不塌、多了不溢出，这一档切换就是让用户在批准之前看见那两种情况。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Blocks, LayoutTemplate, ShieldCheck } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useAssetReviewStore } from '@/stores/assetReviewStore';
import {
  resolveDraftReview, type AssetReviewDraft, type ReviewDecision,
} from '@/services/presentation/assetDrafts';
import {
  buildComponentSrcdoc, defaultsOf, parseComponent, type ComponentField,
} from '@/services/canvas/componentManifest';
import { SECONDARY_W } from '@/services/canvas/templateEngine';
import { render } from '@/services/canvas/templateRuntime';
import { readCanvasTokens } from './canvasTokens';

/** 模板预览框的高度：够看清骨架，又不至于把面板撑破（同模板库面板） */
const PREVIEW_H = 280;

/** 超量档：长文本重复几遍、列表撑到几项 */
const HEAVY_REPEAT = 8;
const HEAVY_ITEMS = 12;

type DataTier = 'sparse' | 'typical' | 'heavy';

const TIERS: Array<{ key: DataTier; label: string; hint: string }> = [
  { key: 'sparse', label: '少量', hint: '字段几乎为空：看数据不全时会不会塌成一片空白' },
  { key: 'typical', label: '典型', hint: '说明书里声明的默认值' },
  { key: 'heavy', label: '超量', hint: '文本拉长、列表撑满：看会不会溢出方块' },
];

/** 默认值本身是个 JSON 数组的字段（列表类组件常见）单独伸缩，其余按纯文本处理 */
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

function tierValue(raw: string, tier: DataTier): string {
  if (tier === 'typical') return raw;
  const list = parseList(raw);
  if (list) {
    if (tier === 'sparse') return JSON.stringify(list.slice(0, 1));
    const many: unknown[] = [];
    while (many.length < HEAVY_ITEMS) many.push(...list);
    return JSON.stringify(many.slice(0, HEAVY_ITEMS));
  }
  if (tier === 'sparse') return '';
  return raw ? Array.from({ length: HEAVY_REPEAT }, () => raw).join(' ') : '';
}

/** 三档测试数据都从说明书的 fields 与它们的默认值生成，不凭空发明字段。 */
export function buildTestData(fields: ComponentField[], tier: DataTier): Record<string, string> {
  if (tier === 'typical') return defaultsOf(fields);
  const data: Record<string, string> = {};
  for (const field of fields) data[field.key] = tierValue(field.default, tier);
  return data;
}

const KIND_ICON = { component: Blocks, template: LayoutTemplate } as const;
const KIND_LABEL = { component: '组件', template: '模板', style_preset: '样式预设' } as const;

function timeLabel(at: number): string {
  return new Date(at).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

/** 内容哈希只给短串：用户核对「面板上这一版和 AI 说的是不是同一版」够用了 */
function hashLabel(hash: string): string {
  return hash.slice(-8);
}

export function AssetReviewPanel({ open, onOpenChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const drafts = useAssetReviewStore(s => s.drafts);
  const refresh = useAssetReviewStore(s => s.refresh);

  const [pickedId, setPickedId] = useState<string | null>(null);
  const [approved, setApproved] = useState('');

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  // 选中的那份被裁定掉（或队列变了）就自动落到队首，别让右栏空着
  const picked = drafts.find(draft => draft.draftId === pickedId) ?? drafts[0] ?? null;

  const handleResolved = async (draft: AssetReviewDraft, decision: ReviewDecision) => {
    setApproved(decision === 'approve' ? draft.name : '');
    setPickedId(null);
    await refresh();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 rounded-2xl p-5 sm:max-w-[880px]">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">资产审核</DialogTitle>
        </DialogHeader>

        <div className="asset-review-grid">
          {/* 左栏：待裁定的草稿 */}
          <div className="asset-review-list">
            {drafts.length === 0 ? (
              <div className="asset-review-empty">
                没有待审的资产。AI 造出模板或组件并送审后，会自动出现在这里。
              </div>
            ) : drafts.map(draft => {
              const Icon = KIND_ICON[draft.assetKind as 'component' | 'template'] ?? Blocks;
              return (
                <div
                  key={draft.draftId}
                  className={`asset-review-row${picked?.draftId === draft.draftId ? ' picked' : ''}`}
                  onClick={() => setPickedId(draft.draftId)}
                >
                  <span className="asset-review-row-ico"><Icon className="h-3.5 w-3.5" strokeWidth={1.75} /></span>
                  <span className="asset-review-row-meta">
                    <span className="asset-review-row-name">{draft.name}</span>
                    <span className="asset-review-row-sub">
                      {KIND_LABEL[draft.assetKind]} · {timeLabel(draft.updatedAt)}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>

          {/* 右栏：预览 + 裁定 */}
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
                onResolved={decision => void handleResolved(picked, decision)}
              />
            ) : (
              <div className="asset-review-empty">
                代码资产要在你的机器上真跑，所以只能由你点头。送审的模板 / 组件会排在左边。
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** 一份草稿的预览与裁定 */
function DraftReview({ draft, onResolved }: {
  draft: AssetReviewDraft;
  onResolved: (decision: ReviewDecision) => void;
}) {
  const [tier, setTier] = useState<DataTier>('typical');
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

      {draft.assetKind === 'component'
        ? <ComponentReviewPreview draft={draft} tier={tier} onTier={setTier} />
        : <TemplateReviewPreview draft={draft} />}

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

      <details className="asset-review-source">
        <summary>查看源码（{draft.code.length} 字符）</summary>
        <pre>{draft.code}</pre>
      </details>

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

/** 组件预览：真沙箱、真数据，切一次档就重拼一次 srcdoc */
function ComponentReviewPreview({ draft, tier, onTier }: {
  draft: AssetReviewDraft;
  tier: DataTier;
  onTier: (tier: DataTier) => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const parsed = useMemo(() => parseComponent(draft.code), [draft.code]);
  const srcdoc = useMemo(() => (parsed.ok
    ? buildComponentSrcdoc(parsed.body, buildTestData(parsed.manifest.fields, tier), readCanvasTokens())
    : ''), [parsed, tier]);

  // srcdoc 走 JS property（同 CompBlockNode 的理由：属性写法不保证触发重新加载）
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
        <span className="asset-review-preview-label">测试数据</span>
        {TIERS.map(item => (
          <button
            key={item.key}
            type="button"
            className={`asset-review-tier${tier === item.key ? ' picked' : ''}`}
            title={item.hint}
            onClick={() => onTier(item.key)}
          >
            {item.label}
          </button>
        ))}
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

/** 模板预览：按模板自带的样例槽位跑一遍完整布局，等比缩进框里（同模板库面板） */
function TemplateReviewPreview({ draft }: { draft: AssetReviewDraft }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [skin, setSkin] = useState<{ doc: string; w: number; h: number } | null>(null);
  const [error, setError] = useState('');
  const [boxW, setBoxW] = useState(0);

  const measureBox = useCallback((el: HTMLDivElement | null) => {
    if (el) setBoxW(el.clientWidth);
  }, []);

  useEffect(() => {
    let cancelled = false;
    render(draft.code, { tokens: readCanvasTokens() })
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
  }, [draft.draftId, draft.code]);

  useEffect(() => {
    const frame = frameRef.current;
    if (frame && skin) frame.srcdoc = skin.doc;
  }, [skin]);

  if (error) {
    return <div className="asset-review-error">这段模板代码跑不起来，没法预览：{error}</div>;
  }
  if (!skin) return <div className="asset-review-empty">正在渲染预览…</div>;

  const scale = boxW ? Math.min(boxW / skin.w, PREVIEW_H / skin.h, 1) : 1;
  return (
    <div className="asset-review-preview">
      <div className="asset-review-preview-bar">
        <span className="asset-review-preview-label">
          骨架预览 · {Math.round(skin.w)}×{Math.round(skin.h)}（模板自带的样例槽位，槽里没有卡片）
        </span>
      </div>
      <div className="asset-review-preview-box" ref={measureBox} style={{ height: PREVIEW_H }}>
        <iframe
          ref={frameRef}
          className="asset-review-skin-frame"
          sandbox=""
          scrolling="no"
          title="模板预览"
          style={{ width: skin.w, height: skin.h, transform: `scale(${scale})`, transformOrigin: '0 0' }}
        />
      </div>
    </div>
  );
}

/**
 * 画布右上工具行的「资产审核」入口。开关状态放 store 而不是组件里——送审那一刻要从
 * services 侧把面板掀开（同 ComponentLibraryEntry 的摆位口径，状态归属不同）。
 */
export function AssetReviewEntry() {
  const open = useAssetReviewStore(s => s.open);
  const setOpen = useAssetReviewStore(s => s.setOpen);
  const refresh = useAssetReviewStore(s => s.refresh);
  const pending = useAssetReviewStore(s => s.drafts.length);

  useEffect(() => { void refresh(); }, [refresh]);

  return (
    <>
      <button
        type="button"
        data-testid="asset-review-entry"
        title="审核 AI 送来的模板 / 组件（代码要在本机跑，得你点头）"
        onClick={() => setOpen(true)}
        className="relative flex items-center gap-1.5 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm backdrop-blur transition-colors hover:bg-accent"
      >
        <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.75} /> 资产审核
        {pending > 0 && <span className="asset-review-badge">{pending}</span>}
      </button>
      <AssetReviewPanel open={open} onOpenChange={setOpen} />
    </>
  );
}
