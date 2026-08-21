/**
 * ConfirmDeleteDialog — 侧栏破坏性操作的二次确认（界面重构 · 批2）
 *
 * 删主题 / 删书共用一枚弹窗，文案由调用方给全。视觉沿用 DeleteTopicDialog 的
 * iOS 告警风：图标徽章 + 居中标题/正文 + 「取消 / 删除」两键，删除为实心红。
 */

import { Trash2 } from 'lucide-react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

export function ConfirmDeleteDialog({
  open,
  title,
  description,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  onOpenChange: (v: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="gap-0 rounded-2xl p-6 sm:max-w-[400px]">
        <DialogHeader className="items-center gap-3 text-center">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
              <Trash2 className="h-[18px] w-[18px]" />
            </span>
            <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
          </div>
          <DialogDescription className="text-center leading-relaxed">{description}</DialogDescription>
        </DialogHeader>

        <div className="mt-6 flex justify-center gap-3">
          <Button variant="outline" size="lg" className="min-w-[96px] rounded-xl" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            variant="destructive"
            size="lg"
            className="min-w-[96px] rounded-xl bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive dark:hover:bg-destructive/90"
            onClick={onConfirm}
          >
            删除
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
