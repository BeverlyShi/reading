/**
 * TemplateLibraryPanel.tsx — 模板库面板（画布布局模板 · 批 1）
 *
 * 一条链路：拿到一段模板代码 → 粘进右栏 → 停手 400ms 自动解析并预览骨架皮肤 → 入库 →
 * 左栏出现 → 从库里「插到画布」长出一块模板区域。
 *
 * 「插到画布」插的永远是**右栏此刻这段代码**（点左栏的模板 = 把它的代码填进右栏），
 * 所以「库里选中的」与「刚粘进来还没入库的」是同一条路径，插入即快照，与库记录不再有关系。
 *
 * 预览走的就是画布上那一套：runtime 里跑 layout/skin 拼出皮肤文档，塞进 `sandbox=""`
 * （不给脚本）+ `pointer-events:none` 的 iframe——所见即所得，安全口径同组件方块。
 * 只看骨架皮肤，不叠槽位框（槽位交互在画布上）。
 *
 * 还有第二种打开方式（批 3）：区域标题条的「编辑代码」把 `editingRegionId` 传进来，
 * 代码框回填那块区域的代码快照，底部换成「应用到区域 / 存为模板 / 取消」——同一段代码，
 * 一条改到区域上、一条存进库，两件事分得清清楚楚。槽位模型换了就不叫「原地换骨架」了，
 * 红字挡住并把「插到画布」露出来当退路。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { LayoutTemplate, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useTemplateLibraryStore } from '@/stores/templateLibraryStore';
import { useCanvasRegionStore } from '@/stores/canvasRegionStore';
import { SECONDARY_W, type SlotModel, type TemplateManifest } from '@/services/canvas/templateEngine';
import { render } from '@/services/canvas/templateRuntime';
import { TEMPLATE_SAMPLES } from '@/services/canvas/templateSamples';
import type { CanvasScope } from '@/services/canvas/types';
import { readCanvasTokens } from './canvasTokens';

const MODEL_LABEL: Record<SlotModel, string> = { list: '列表', tree: '树', grid: '格子' };

/** 预览框的高度：够看清骨架长什么样，又不至于把面板撑破 */
const PREVIEW_H = 300;
/** 停手多久才去解析。模板代码是整段粘进来的，跟着每次按键跑纯属浪费。 */
const PARSE_DEBOUNCE = 400;

interface Preview {
  manifest: TemplateManifest;
  size: { w: number; h: number };
  skinDoc: string;
  slotCount: number;
}

/** 新区域摆在视口中央时，从中心往上让出多少（让标题条与前几个槽位一起进视野） */
const INSERT_TOP_LIFT = 260;
/** 已有区域时，新区域摆在最右那块的右侧留多少间距 */
const INSERT_GAP = 80;

export function TemplateLibraryPanel({ open, onOpenChange, scope, getInsertPoint, editingRegionId }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 插到哪块画布上；缺省（画布外的入口）时「插到画布」不可用 */
  scope?: CanvasScope;
  /** 视口中央的画布坐标，由画布提供（面板自己算不出镜头） */
  getInsertPoint?: () => { x: number; y: number };
  /** 给出区域 id = 开成「编辑这块区域的代码」模式（区域标题条的「编辑代码」） */
  editingRegionId?: string;
}) {
  const templates = useTemplateLibraryStore(s => s.templates);
  const loadTemplates = useTemplateLibraryStore(s => s.loadTemplates);
  const addFromSource = useTemplateLibraryStore(s => s.addFromSource);
  const removeTemplate = useTemplateLibraryStore(s => s.removeTemplate);
  const addRegionFromSource = useCanvasRegionStore(s => s.addRegionFromSource);
  const updateSource = useCanvasRegionStore(s => s.updateSource);
  const editingRegion = useCanvasRegionStore(
    s => (editingRegionId ? s.regions.find(r => r.id === editingRegionId) : undefined),
  );

  const [source, setSource] = useState('');
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [samplesOpen, setSamplesOpen] = useState(false);
  const [boxW, setBoxW] = useState(0);
  const frameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (open) void loadTemplates();
  }, [open, loadTemplates]);

  // 编辑区域模式：开面板时把区域的代码快照回填进代码框（改的是快照，与库里的记录无关）
  useEffect(() => {
    if (!open || !editingRegionId) return;
    const region = useCanvasRegionStore.getState().regions.find(r => r.id === editingRegionId);
    setSource(region?.source ?? '');
    setPickedId(null);
    setError('');
  }, [open, editingRegionId]);

  // 输入防抖：停手 400ms 才求值 + 跑一次渲染（用模板自带的 initialSlots，槽里没有卡）
  useEffect(() => {
    const code = source.trim();
    if (!open || !code) { setPreview(null); setError(''); return; }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      render(code, { tokens: readCanvasTokens() })
        .then(res => {
          if (cancelled) return;
          setError('');
          setPreview({ manifest: res.manifest, size: res.size, skinDoc: res.skinDoc, slotCount: res.flat.length });
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setPreview(null);
          setError(`解析失败：${err instanceof Error ? err.message : String(err)}`);
        });
    }, PARSE_DEBOUNCE);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [source, open]);

  // srcdoc 走 JS property（同 CompBlockNode 的理由：属性写法不保证触发重新加载）
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !preview) return;
    frame.srcdoc = preview.skinDoc;
  }, [preview]);

  const measureBox = useCallback((el: HTMLDivElement | null) => {
    if (el) setBoxW(el.clientWidth);
  }, []);

  const handleSave = async () => {
    if (!preview) return;
    try {
      await addFromSource(source);
      setError('');
      // 编辑区域模式下「存为模板」只是顺手留一份底稿，代码框还要接着改，不清空
      if (editingRegionId) return;
      setSource('');
      setPreview(null);
      setPickedId(null);
    } catch (err) {
      setError(`入库失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /**
   * 应用到区域：原地换骨架 / 换皮肤，槽位与卡片一个不动（参数只做对账，见 store.updateSource）。
   * 槽位模型不同的那条路早被 modelMismatch 挡住了，这里只兜住代码本身跑不起来的意外。
   */
  const handleApply = async () => {
    if (!preview || !editingRegionId) return;
    try {
      await updateSource(editingRegionId, source);
      onOpenChange(false);
    } catch (err) {
      setError(`应用失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /**
   * 插到画布：首块放视口中央，之后的排到最右那块的右侧——两块区域叠在一起谁也看不清。
   * 插入即快照，与库里的记录不再有关系（库里改了删了都影响不到它）。
   */
  const handleInsert = async () => {
    if (!preview || !scope) return;
    const regions = useCanvasRegionStore.getState().regions;
    const center = getInsertPoint?.() ?? { x: 0, y: 0 };
    const docWidth = preview.size.w + (preview.manifest.hasSecondary ? SECONDARY_W : 0);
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
    try {
      await addRegionFromSource(scope, source, at);
      onOpenChange(false);
    } catch (err) {
      setError(`插到画布失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // 槽位模型换了就不是「原地换骨架」：槽位数据的形状对不上，只能另插一块新区域
  const modelMismatch = !!(editingRegion && preview && preview.manifest.slotModel !== editingRegion.slotModel);

  // 皮肤文档比预览框大得多，等比缩到框里看个轮廓（放大没意义，最多 1:1）
  const docW = preview ? preview.size.w + (preview.manifest.hasSecondary ? SECONDARY_W : 0) : 0;
  const scale = preview && boxW ? Math.min(boxW / docW, PREVIEW_H / preview.size.h, 1) : 1;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 rounded-2xl p-5 sm:max-w-[880px]">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">
            {editingRegionId ? `编辑区域代码 · ${editingRegion?.name || '未命名模板'}` : '模板库'}
          </DialogTitle>
        </DialogHeader>

        <div className="tpl-lib-grid">
          {/* 左栏：库里已有的模板 */}
          <div className="tpl-lib-list">
            {templates.length === 0 ? (
              <div className="tpl-lib-empty">还没有模板，粘一段模板代码或填入样例</div>
            ) : templates.map(t => (
              // 点一行 = 把它的代码填进右栏：预览、入库、插到画布之后都只认右栏这段代码
              <div
                key={t.id}
                className={`tpl-lib-row group${pickedId === t.id ? ' picked' : ''}`}
                onClick={() => { setPickedId(t.id); setSource(t.source); }}
              >
                <span className="tpl-lib-row-ico"><LayoutTemplate className="h-3.5 w-3.5" strokeWidth={1.75} /></span>
                <span className="tpl-lib-row-meta">
                  <span className="tpl-lib-row-name">{t.name}</span>
                  <span className="tpl-lib-row-sub">{MODEL_LABEL[t.slotModel] ?? t.slotModel}</span>
                </span>
                <button
                  type="button"
                  className="tpl-lib-row-del"
                  title="从库中删除（画布上已插入的区域不受影响）"
                  onClick={e => { e.stopPropagation(); void removeTemplate(t.id); }}
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              </div>
            ))}
          </div>

          {/* 右栏：粘贴 → 预览 → 入库 */}
          <div className="tpl-lib-editor">
            <textarea
              className="tpl-lib-input"
              placeholder="把模板代码整段粘进来，形如 ({ name, slotModel, params, layout, skin })"
              value={source}
              onChange={e => setSource(e.target.value)}
              spellCheck={false}
            />
            <div className="flex items-center gap-2">
              <div className="tpl-lib-samples">
                <Button
                  variant="outline" size="sm" className="rounded-lg"
                  onClick={() => setSamplesOpen(v => !v)}
                >
                  填入样例 ▾
                </Button>
                {samplesOpen && (
                  <div className="tpl-lib-menu">
                    {TEMPLATE_SAMPLES.map(s => (
                      <button
                        key={s.key}
                        type="button"
                        className="tpl-lib-menu-item"
                        onClick={() => { setSource(s.source); setSamplesOpen(false); }}
                      >
                        {s.name}
                        <span className="tpl-lib-menu-sub">{MODEL_LABEL[s.slotModel]}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {editingRegionId ? (
                <>
                  <Button
                    size="sm" className="rounded-lg"
                    disabled={!preview || modelMismatch}
                    title="原地换掉这块区域的骨架与皮肤，槽位和卡片不动"
                    onClick={() => void handleApply()}
                  >
                    应用到区域
                  </Button>
                  <Button variant="outline" size="sm" className="rounded-lg" disabled={!preview} onClick={() => void handleSave()}>
                    存为模板
                  </Button>
                  {/* 模型对不上时唯一的出路：另插一块新区域 */}
                  {modelMismatch && (
                    <Button
                      variant="outline" size="sm" className="rounded-lg"
                      disabled={!scope}
                      onClick={() => void handleInsert()}
                    >
                      插到画布
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" className="rounded-lg" onClick={() => onOpenChange(false)}>
                    取消
                  </Button>
                </>
              ) : (
                <>
                  <Button size="sm" className="rounded-lg" disabled={!preview} onClick={() => void handleSave()}>
                    入库
                  </Button>
                  <Button
                    variant="outline" size="sm" className="rounded-lg"
                    disabled={!preview || !scope}
                    title={scope ? '在画布上长出一块模板区域' : '先打开一块画布'}
                    onClick={() => void handleInsert()}
                  >
                    插到画布
                  </Button>
                </>
              )}
            </div>
            {modelMismatch && editingRegion && preview && (
              <div className="tpl-lib-error">
                槽位模型不同（这段代码是「{MODEL_LABEL[preview.manifest.slotModel]}」，
                当前区域是「{MODEL_LABEL[editingRegion.slotModel]}」），只能新建区域
              </div>
            )}
            {error && <div className="tpl-lib-error">{error}</div>}
            {preview && (
              <div className="tpl-lib-preview">
                <div className="tpl-lib-preview-label">
                  预览 · {preview.manifest.name} · {MODEL_LABEL[preview.manifest.slotModel]} ·
                  {' '}{preview.slotCount} 个槽位 · {Math.round(preview.size.w)}×{Math.round(preview.size.h)}
                </div>
                <div className="tpl-lib-preview-box" ref={measureBox} style={{ height: PREVIEW_H }}>
                  <iframe
                    ref={frameRef}
                    className="tpl-lib-preview-frame"
                    sandbox=""
                    scrolling="no"
                    title="模板预览"
                    style={{
                      width: docW,
                      height: preview.size.h,
                      transform: `scale(${scale})`,
                      transformOrigin: '0 0',
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 画布右上工具行的「模板库」入口。自包含（自己管开关状态），CanvasInner 只负责摆位置——
 * 同 ComponentLibraryEntry 的口径。
 */
export function TemplateLibraryEntry({ scope, getInsertPoint }: {
  scope?: CanvasScope;
  getInsertPoint?: () => { x: number; y: number };
} = {}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-testid="template-library-entry"
        title="管理画布上的布局模板"
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm backdrop-blur transition-colors hover:bg-accent"
      >
        <LayoutTemplate className="h-3.5 w-3.5" strokeWidth={1.75} /> 模板库
      </button>
      <TemplateLibraryPanel open={open} onOpenChange={setOpen} scope={scope} getInsertPoint={getInsertPoint} />
    </>
  );
}
