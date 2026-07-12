/**
 * HardDeleteIslandDialog — 彻底删除岛二次确认弹窗（BEV-335 S4，从 CanvasOverlays 拆出）
 *
 * 危险操作提示 + 取消/确认按钮
 */

import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';

interface HardDeleteIslandDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  islandTitle?: string | null;
  onConfirm: () => Promise<void>;
}

export function HardDeleteIslandDialog({
  open, onOpenChange, islandTitle, onConfirm,
}: HardDeleteIslandDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="gap-0 rounded-2xl p-6 sm:max-w-[400px]">
        <DialogHeader className="items-center gap-3 text-center">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
              <Trash2 className="h-[18px] w-[18px]" />
            </span>
            <DialogTitle className="text-base font-semibold">删除簇及全部内容？</DialogTitle>
          </div>
          <DialogDescription className="text-center leading-relaxed">
            将永久删除簇「{islandTitle || '未命名'}」及其所有节点、连线。
            此操作不可撤销。
          </DialogDescription>
        </DialogHeader>

        <div className="mt-5 flex justify-center gap-3">
          <Button
            variant="outline"
            size="lg"
            className="min-w-[96px] rounded-xl"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            variant="destructive"
            size="lg"
            className="min-w-[96px] rounded-xl bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive dark:hover:bg-destructive/90"
            onClick={async () => {
              await onConfirm();
              onOpenChange(false);
            }}
          >
            删除
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
