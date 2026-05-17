import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { useMindmapStore } from '@/stores/mindmapStore';
import type { MindmapNode } from '@/types/mindmap';

interface NodeContextMenuProps {
  node: MindmapNode;
  x: number;
  y: number;
  onClose: () => void;
  onJumpToSource: (node: MindmapNode) => void;
}

interface MenuItem {
  label: string;
  disabled?: boolean;
  disabledReason?: string;
  danger?: boolean;
  onClick: () => void;
}

export function NodeContextMenu({ node, x, y, onClose, onJumpToSource }: NodeContextMenuProps) {
  const userAddNode    = useMindmapStore(s => s.userAddNode);
  const userDeleteNode = useMindmapStore(s => s.userDeleteNode);
  const toggleNodeLock = useMindmapStore(s => s.toggleNodeLock);

  const ref = useRef<HTMLDivElement>(null);

  // Close on outside click or Escape
  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  // Clamp menu inside viewport after mount
  useEffect(() => {
    if (!ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (rect.right > vw) ref.current.style.left = `${x - rect.width}px`;
    if (rect.bottom > vh) ref.current.style.top = `${y - rect.height}px`;
  }, [x, y]);

  const isRoot   = node.nodeType === 'core_claim';
  const isLocked = node.isLocked;
  const canJump  = !!(node.cfiHint || node.chapterRef);

  const items: MenuItem[] = [
    {
      label: '编辑标签',
      disabled: isLocked,
      disabledReason: isLocked ? '请先解锁节点' : undefined,
      onClick: () => {
        document.dispatchEvent(new CustomEvent('mindmap:beginEdit', { detail: node.id }));
        onClose();
      },
    },
    {
      label: '添加子节点',
      disabled: isLocked,
      disabledReason: isLocked ? '请先解锁节点' : undefined,
      onClick: async () => {
        try {
          await userAddNode(node.id, '新节点', 'argument');
          onClose();
        } catch (err) {
          toast.error(`添加节点失败：${String(err)}`);
        }
      },
    },
    ...(isRoot ? [] : [{
      label: '添加兄弟节点',
      disabled: isLocked || !node.parentId,
      onClick: async () => {
        if (!node.parentId) return;
        try {
          await userAddNode(node.parentId, '新节点', node.nodeType);
          onClose();
        } catch (err) {
          toast.error(`添加节点失败：${String(err)}`);
        }
      },
    }]),
    {
      label: isLocked ? '解锁节点' : '锁定节点',
      onClick: async () => {
        try {
          await toggleNodeLock(node.id);
          onClose();
        } catch (err) {
          toast.error(`操作失败：${String(err)}`);
        }
      },
    },
    ...(canJump ? [{
      label: '跳转到原文',
      onClick: () => {
        onJumpToSource(node);
        onClose();
      },
    }] : []),
    ...(!isRoot && !isLocked ? [{
      label: '删除节点',
      danger: true,
      onClick: async () => {
        try {
          await userDeleteNode(node.id);
          onClose();
        } catch (err) {
          toast.error(`删除节点失败：${String(err)}`);
        }
      },
    }] : []),
  ];

  return (
    <div
      ref={ref}
      className="fixed z-50 min-w-[140px] rounded-lg border border-border/60 bg-background/95 backdrop-blur-sm shadow-lg py-1"
      style={{ left: x, top: y }}
    >
      {items.map((item, i) => (
        <button
          key={i}
          disabled={item.disabled}
          title={item.disabledReason}
          className={cn(
            'w-full text-left px-3 py-1.5 text-sm transition-colors',
            item.disabled
              ? 'text-muted-foreground/40 cursor-not-allowed'
              : item.danger
              ? 'text-destructive hover:bg-destructive/10'
              : 'text-foreground/80 hover:bg-muted/50',
          )}
          onClick={item.disabled ? undefined : item.onClick}
        >
          {item.label}
          {item.disabled && item.disabledReason && (
            <span className="ml-1 text-[10px] text-muted-foreground/40">({item.disabledReason})</span>
          )}
        </button>
      ))}
    </div>
  );
}
