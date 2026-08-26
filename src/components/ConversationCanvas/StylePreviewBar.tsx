/**
 * StylePreviewBar —— 样式预览浮条（画布资产 V2.1 · 批 4）
 *
 * AI 造出一份样式预设草稿后会先在画布上临时套一下（preview_canvas_asset_draft），
 * 那一层覆盖只活在内存里。浮条是它唯一的出口：告诉用户「现在看到的是预览」，
 * 并给一个随时退出的入口。发布或换一次预览都会顶掉它。
 */
import { Palette, X } from 'lucide-react';

export function StylePreviewBar({ name, onExit }: { name: string; onExit: () => void }) {
  return (
    <div
      data-testid="style-preview-bar"
      className="absolute top-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-[var(--canvas-accent)] bg-background/90 px-3 py-1.5 shadow-[var(--canvas-shadow)] backdrop-blur"
    >
      <Palette className="h-3.5 w-3.5 text-[var(--canvas-accent-title)]" strokeWidth={1.75} />
      <span className="text-xs text-[var(--canvas-sum)]">样式预览：{name || '未命名预设'}</span>
      <div className="h-4 w-px bg-[var(--canvas-node-bd)]" />
      <button
        type="button"
        onClick={onExit}
        title="退出预览，恢复画布原本的样式（预览没有落库）"
        className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
      >
        <X className="h-3.5 w-3.5" strokeWidth={1.75} /> 退出预览
      </button>
    </div>
  );
}
