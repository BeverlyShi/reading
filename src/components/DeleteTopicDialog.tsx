/**
 * DeleteTopicDialog — 删除主题确认弹窗（BEV-159 验收补充）
 *
 * 只有非空主题需要确认（空主题直接删，TopicsView 内联处理）；
 * 有活跃研究项目的主题删除入口隐藏（须先走「解散项目」）。
 * 视觉对齐 BEV-144 iOS 告警风：图标徽章 + 居中标题/正文 + 实心红「删除主题」+ 无右上 ✕。
 */

import { Trash2 } from 'lucide-react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { Topic } from '@/types/book';

export function DeleteTopicDialog({
  topic,
  count,
  open,
  onOpenChange,
  onConfirm,
}: {
  topic: Topic | null;
  /** 主题内内容数（仅非空主题会走到这个弹窗） */
  count: number;
  open: boolean;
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
            <DialogTitle className="text-base font-semibold">
              删除主题{topic ? `「${topic.name}」` : ''}？
            </DialogTitle>
          </div>
          <DialogDescription className="text-center leading-relaxed">
            其中 {count} 项内容将回到「未归类」，解除钉住后交还 AI 重新归类。
            内容本身不会被删除。
          </DialogDescription>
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
            删除主题
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
