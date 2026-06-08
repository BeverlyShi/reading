/**
 * RelationPicker — 跨簇连线回退选择器（C3 BEV-120）
 *
 * 当系统未在书中检索到证据、或 AI 判定二者无明确关系时弹出，
 * 让用户从 5 种关系（导致/组成/对比/支撑/解决）中手动选一个。
 * 选定 → 上层按用户拖拽方向建无证据边；取消 → 不建边。
 *
 * 轻量浮层，绝对定位于画布容器左上角，风格对齐 CanvasInfoCard。
 */

import { X } from 'lucide-react';
import { REL_TYPES, REL_LABEL_CN, type RelationshipType } from '@/services/canvasService';

interface RelationPickerProps {
  onSelect: (type: RelationshipType) => void;
  onCancel: () => void;
}

export function RelationPicker({ onSelect, onCancel }: RelationPickerProps) {
  return (
    <div className="absolute top-3 left-3 z-10 w-64 max-w-[calc(100%-1.5rem)] rounded-xl border border-border bg-background shadow-lg overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 border-b border-border/60">
        <span className="text-[11px] font-medium text-muted-foreground">手动指定关系</span>
        <button
          type="button"
          onClick={onCancel}
          className="text-muted-foreground/50 hover:text-foreground transition-colors"
          aria-label="取消"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="px-3 py-2.5 space-y-2.5">
        <p className="text-[11px] text-muted-foreground/80 leading-relaxed">
          未在书中找到二者的直接关联，请手动指定关系
        </p>
        <div className="grid grid-cols-2 gap-1.5">
          {REL_TYPES.map(type => (
            <button
              key={type}
              type="button"
              onClick={() => onSelect(type)}
              className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-foreground/80 hover:bg-muted hover:text-foreground transition-colors"
            >
              {REL_LABEL_CN[type]}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
