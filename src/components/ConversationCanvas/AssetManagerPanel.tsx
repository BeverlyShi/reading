/**
 * AssetManagerPanel.tsx — 「我的资产」面板（画布资产 V2.2 · 批 7）
 *
 * 资产造出来之后总得有个地方看见它们：这台机器上有哪些样式预设 / 模板 / 组件，哪些还是
 * AI 手里没发出去的草稿。列表 + 预览 + 改名 + 删除，最简一档，不做编辑器（改内容仍然是
 * 让 AI 改草稿再发布那条路）。
 *
 * 两处口径写在 services/presentation/assetInventory.ts 的文件头，这里只是它的界面：
 * **删除只禁后续选择**（画布上已插入的是快照，一个像素都不会变），**改名不产生新版本**。
 *
 * 预览走的还是资产真正上画布那一套：组件拼沙箱 srcdoc、模板跑一遍 layout + skin
 * （同资产审核面板与模板库面板），样式预设直接把生效的变量列出来。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Blocks, LayoutTemplate, Package, Palette } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  deleteCanvasAsset, listCanvasAssets, renameCanvasAsset, type AssetInventoryItem,
} from '@/services/presentation/assetInventory';
import { buildComponentSrcdoc, defaultsOf, parseComponent } from '@/services/canvas/componentManifest';
import { SECONDARY_W } from '@/services/canvas/templateEngine';
import { render } from '@/services/canvas/templateRuntime';
import { readCanvasTokens } from './canvasTokens';

/** 模板预览框的高度（同资产审核面板） */
const PREVIEW_H = 260;

const KIND_ICON = { style_preset: Palette, template: LayoutTemplate, component: Blocks } as const;
const KIND_LABEL = { style_preset: '样式预设', template: '模板', component: '组件' } as const;

const STATUS_LABEL: Record<string, string> = {
  published: '已发布',
  retired: '已删除',
  draft: '草稿',
  validated: '已校验',
  previewed: '已预览',
  needs_user_review: '待审核',
  rejected: '已放弃',
};

type Filter = 'all' | 'published' | 'draft';

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'published', label: '已发布' },
  { key: 'draft', label: '草稿' },
];

function timeLabel(at: number): string {
  return new Date(at).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function versionLabel(item: AssetInventoryItem): string {
  return item.version === null ? STATUS_LABEL[item.status] ?? item.status : `v${item.version}`;
}

export function AssetManagerPanel({ open, onOpenChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [items, setItems] = useState<AssetInventoryItem[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    try {
      setItems(await listCanvasAssets());
      setError('');
    } catch (err) {
      setError(`读取资产失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  useEffect(() => {
    if (open) void reload();
  }, [open, reload]);

  const shown = useMemo(() => items.filter(item => (
    filter === 'all' ? true : filter === 'published' ? item.published : !item.published
  )), [items, filter]);

  // 选中的那条被删掉（或筛没了）就落到第一条，别让右栏空着
  const picked = shown.find(item => item.key === pickedKey) ?? shown[0] ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 rounded-2xl p-5 sm:max-w-[880px]">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">我的资产</DialogTitle>
        </DialogHeader>

        <div className="asset-manager-filters">
          {FILTERS.map(item => (
            <button
              key={item.key}
              type="button"
              className={`asset-review-tier${filter === item.key ? ' picked' : ''}`}
              onClick={() => setFilter(item.key)}
            >
              {item.label}
            </button>
          ))}
          <span className="asset-review-preview-label">共 {shown.length} 项</span>
        </div>

        <div className="asset-review-grid">
          {/* 左栏：三类资产 + 没发出去的草稿 */}
          <div className="asset-review-list">
            {shown.length === 0 ? (
              <div className="asset-review-empty">
                这里还没有东西。让 AI 造一个样式预设 / 模板 / 组件，发布之后就会列在这儿。
              </div>
            ) : shown.map(item => {
              const Icon = KIND_ICON[item.kind] ?? Package;
              return (
                <div
                  key={item.key}
                  data-testid="asset-manager-row"
                  className={`asset-review-row${picked?.key === item.key ? ' picked' : ''}`}
                  onClick={() => setPickedKey(item.key)}
                >
                  <span className="asset-review-row-ico"><Icon className="h-3.5 w-3.5" strokeWidth={1.75} /></span>
                  <span className="asset-review-row-meta">
                    <span className="asset-review-row-name">{item.name}</span>
                    <span className="asset-review-row-sub">
                      {KIND_LABEL[item.kind]} · {versionLabel(item)}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>

          {/* 右栏：预览 + 改名 + 删除 */}
          <div className="asset-review-detail">
            {error && <div className="asset-review-error">{error}</div>}
            {picked ? (
              <AssetDetail
                key={picked.key}
                item={picked}
                onChanged={() => void reload()}
              />
            ) : (
              <div className="asset-review-empty">左边选一项看它长什么样。</div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** 一份资产的详情：预览 / 历史版本 / 改名 / 删除 */
function AssetDetail({ item, onChanged }: {
  item: AssetInventoryItem;
  onChanged: () => void;
}) {
  const [name, setName] = useState(item.name);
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

  return (
    <>
      <div className="asset-review-head">
        <span className="asset-review-title">{item.name}</span>
        <span className="asset-review-sub">
          {KIND_LABEL[item.kind]} · {versionLabel(item)} · {timeLabel(item.updatedAt)}
          {item.draftId ? ' · 还没发布' : ''}
        </span>
      </div>

      {item.description && <div className="asset-review-sub">{item.description}</div>}

      {item.kind === 'style_preset'
        ? <StylePresetPreview tokens={item.tokens} />
        : item.kind === 'component'
          ? <ComponentPreview code={item.source} />
          : <TemplatePreview code={item.source} />}

      {item.versions.length > 1 && (
        <div className="asset-manager-versions">
          <div className="asset-review-preview-label">历史版本（同一个 id 每发布一版留一行）</div>
          {item.versions.map(version => (
            <div key={version.version} className="asset-manager-version">
              v{version.version} · {STATUS_LABEL[version.status] ?? version.status} · {timeLabel(version.createdAt)}
            </div>
          ))}
        </div>
      )}
      {item.kind !== 'style_preset' && !item.draftId && (
        <div className="asset-review-preview-label">
          当前 v{item.version}；历史版本不留行，保留在已插入画布的快照里。
        </div>
      )}

      {error && <div className="asset-review-error">{error}</div>}

      <div className="flex items-center gap-2">
        {!item.draftId && (
          <>
            <input
              className="asset-manager-name"
              value={name}
              disabled={busy}
              onChange={e => setName(e.target.value)}
              spellCheck={false}
            />
            <Button
              size="sm" className="rounded-lg"
              data-testid="asset-manager-rename"
              disabled={busy || !name.trim() || name.trim() === item.name}
              title="只改名字，不产生新版本"
              onClick={() => void act(() => renameCanvasAsset(item, name))}
            >
              改名
            </Button>
          </>
        )}
        {confirming ? (
          <>
            <Button
              variant="destructive" size="sm" className="rounded-lg"
              data-testid="asset-manager-delete-confirm"
              disabled={busy}
              onClick={() => void act(() => deleteCanvasAsset(item))}
            >
              确认删除
            </Button>
            <Button variant="ghost" size="sm" className="rounded-lg" onClick={() => setConfirming(false)}>
              取消
            </Button>
          </>
        ) : (
          <Button
            variant="outline" size="sm" className="rounded-lg"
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
    </>
  );
}

/** 样式预设没有可执行代码，把生效的那批变量原样列出来（色值多给一块色板） */
function StylePresetPreview({ tokens }: { tokens: Record<string, string> }) {
  const entries = Object.entries(tokens);
  if (entries.length === 0) {
    return <div className="asset-review-empty">这份预设没有覆盖任何画布变量。</div>;
  }
  return (
    <div className="asset-manager-tokens">
      {entries.map(([name, value]) => (
        <div key={name} className="asset-manager-token">
          <span className="asset-manager-swatch" style={{ background: value }} />
          <span className="asset-manager-token-name">{name}</span>
          <span className="asset-manager-token-value">{value}</span>
        </div>
      ))}
    </div>
  );
}

/** 组件预览：真沙箱、说明书里的默认值（同资产审核面板的「典型」档） */
function ComponentPreview({ code }: { code: string }) {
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
    <div className="asset-review-preview">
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

/** 模板预览：按模板自带的样例槽位跑一遍布局，等比缩进框里（同资产审核面板） */
function TemplatePreview({ code }: { code: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [skin, setSkin] = useState<{ doc: string; w: number; h: number } | null>(null);
  const [error, setError] = useState('');
  const [boxW, setBoxW] = useState(0);

  const measureBox = useCallback((el: HTMLDivElement | null) => {
    if (el) setBoxW(el.clientWidth);
  }, []);

  useEffect(() => {
    let cancelled = false;
    render(code, { tokens: readCanvasTokens() })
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
  }, [code]);

  useEffect(() => {
    const frame = frameRef.current;
    if (frame && skin) frame.srcdoc = skin.doc;
  }, [skin]);

  if (error) return <div className="asset-review-error">这段模板代码跑不起来，没法预览：{error}</div>;
  if (!skin) return <div className="asset-review-empty">正在渲染预览…</div>;

  const scale = boxW ? Math.min(boxW / skin.w, PREVIEW_H / skin.h, 1) : 1;
  return (
    <div className="asset-review-preview">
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

/** 画布右上工具行的「我的资产」入口。自包含（自己管开关状态），同 ComponentLibraryEntry。 */
export function AssetManagerEntry() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-testid="asset-manager-entry"
        title="看看这台机器上有哪些样式预设 / 模板 / 组件"
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm backdrop-blur transition-colors hover:bg-accent"
      >
        <Package className="h-3.5 w-3.5" strokeWidth={1.75} /> 我的资产
      </button>
      <AssetManagerPanel open={open} onOpenChange={setOpen} />
    </>
  );
}
