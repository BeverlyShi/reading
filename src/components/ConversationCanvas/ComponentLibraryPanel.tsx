/**
 * ComponentLibraryPanel.tsx — 组件库面板（画布交互重构 · 批 2）
 *
 * 一条链路：用户从 coding agent 拿到「说明书头 + 自包含代码」→ 粘进右栏 → 解析并预览 →
 * 入库 → 左栏列表出现 → 之后在卡片里用 / 菜单插入。
 *
 * 解析与入库分两步（而不是粘完直接存）：组件是别处生成的一段代码，用户在按下「入库」之前
 * 有权先看见它长什么样。预览用的就是插进卡片后的同一套沙箱渲染，所见即所得。
 *
 * 从库里删组件只删库记录：已插入卡片的方块是快照，照常渲染（见 CompBlockNode）。
 */
import { useEffect, useRef, useState } from 'react';
import { Blocks, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useComponentLibraryStore } from '@/stores/componentLibraryStore';
import {
  buildComponentSrcdoc, defaultsOf, fieldsLabel, findRemoteRefs, parseComponent,
  type ComponentManifest,
} from '@/services/canvas/componentManifest';
import { SAMPLE_COMPONENT } from '@/services/canvas/componentSample';
import { readCanvasTokens } from './canvasTokens';

interface Draft {
  manifest: ComponentManifest;
  body: string;
}

export function ComponentLibraryPanel({ open, onOpenChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const components = useComponentLibraryStore(s => s.components);
  const loadComponents = useComponentLibraryStore(s => s.loadComponents);
  const addFromSource = useComponentLibraryStore(s => s.addFromSource);
  const removeComponent = useComponentLibraryStore(s => s.removeComponent);

  const [source, setSource] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState('');
  const previewRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (open) void loadComponents();
  }, [open, loadComponents]);

  // 预览的 srcdoc 走 JS property（同 CompBlockNode 的理由：属性写法不保证触发重新加载）
  useEffect(() => {
    const frame = previewRef.current;
    if (!frame || !draft) return;
    frame.srcdoc = buildComponentSrcdoc(draft.body, defaultsOf(draft.manifest.fields), readCanvasTokens());
  }, [draft]);

  const resetDraft = () => { setDraft(null); setError(''); };

  const handleParse = () => {
    const parsed = parseComponent(source);
    if (!parsed.ok) { setDraft(null); setError(`解析失败：${parsed.error}`); return; }
    setError('');
    setDraft({ manifest: parsed.manifest, body: parsed.body });
  };

  const handleSave = async () => {
    if (!draft) return;
    try {
      await addFromSource(source);
      setSource('');
      resetDraft();
    } catch (err) {
      setError(`入库失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 rounded-2xl p-5 sm:max-w-[880px]">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">组件库</DialogTitle>
        </DialogHeader>

        <div className="comp-lib-grid">
          {/* 左栏：库里已有的组件 */}
          <div className="comp-lib-list">
            {components.length === 0 ? (
              <div className="comp-lib-empty">还没有组件，粘贴一段代码开始</div>
            ) : components.map(c => (
              <div key={c.id} className="comp-lib-row group">
                <span className="comp-lib-row-ico"><Blocks className="h-3.5 w-3.5" strokeWidth={1.75} /></span>
                <span className="comp-lib-row-meta">
                  <span className="comp-lib-row-name">{c.name}</span>
                  <span className="comp-lib-row-sub">{fieldsLabel(c.fields.length)}</span>
                  {/* 沙箱已禁网：早年攒下的组件若引了 CDN 资源，会静默少一块，先给一句话 */}
                  {findRemoteRefs(c.body).length > 0 && (
                    <span className="comp-lib-row-warn" title="组件沙箱不允许联网，远程脚本 / 图片 / 字体不会加载">
                      含远程资源，已被禁网，可能显示不完整
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className="comp-lib-row-del"
                  title="从库中删除（已插入卡片的方块不受影响）"
                  onClick={() => void removeComponent(c.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              </div>
            ))}
          </div>

          {/* 右栏：粘贴 → 解析 → 预览 → 入库 */}
          <div className="comp-lib-editor">
            <textarea
              className="comp-lib-input"
              placeholder="把组件代码整段粘进来（开头需要 <!--@component … --> 说明书头）"
              value={source}
              onChange={e => { setSource(e.target.value); if (draft || error) resetDraft(); }}
              spellCheck={false}
            />
            <div className="flex items-center gap-2">
              <Button
                variant="outline" size="sm" className="rounded-lg"
                onClick={() => { setSource(SAMPLE_COMPONENT); resetDraft(); }}
              >
                填入样例：旅行行程
              </Button>
              <Button variant="outline" size="sm" className="rounded-lg" onClick={handleParse}>
                解析并预览
              </Button>
              <Button size="sm" className="rounded-lg" disabled={!draft} onClick={() => void handleSave()}>
                入库
              </Button>
            </div>
            {error && <div className="comp-lib-error">{error}</div>}
            {draft && (
              <div className="comp-lib-preview">
                <div className="comp-lib-preview-label">
                  预览 · {draft.manifest.name} · {fieldsLabel(draft.manifest.fields.length)} · 高 {draft.manifest.height}px
                </div>
                <iframe
                  ref={previewRef}
                  className="comp-lib-preview-frame"
                  sandbox="allow-scripts"
                  scrolling="no"
                  title="组件预览"
                  style={{ height: draft.manifest.height }}
                />
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 画布右上工具行的「组件库」入口。自包含（自己管开关状态），CanvasInner 只负责摆位置——
 * 同 ArticleDraftEntry 的口径。
 */
export function ComponentLibraryEntry() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-testid="component-library-entry"
        title="管理可插入卡片的组件"
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm backdrop-blur transition-colors hover:bg-accent"
      >
        <Blocks className="h-3.5 w-3.5" strokeWidth={1.75} /> 组件库
      </button>
      <ComponentLibraryPanel open={open} onOpenChange={setOpen} />
    </>
  );
}
