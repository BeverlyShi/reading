/**
 * DeleteTopicDialog — 删除主题确认弹窗（BEV-159；BEV-194 统一删除）
 *
 * 无书且无研究的主题直接删（TopicsView 内联处理）；有书或有研究 → 此弹窗二次确认。
 * BEV-194：删除是唯一破坏性操作（硬删、无撤销）——hasResearch 时额外告知「研究产出将永久清除」。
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
  hasResearch,
  open,
  onOpenChange,
  onConfirm,
}: {
  topic: Topic | null;
  /** 主题内内容数（有书或有研究才会走到这个弹窗；纯研究的空主题 count 可为 0） */
  count: number;
  /** 该主题是否已有研究产出（归纳/跨书连线/综合区）——决定是否追加不可逆清除告知 */
  hasResearch: boolean;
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
            {count > 0 && (
              <>其中 <b className="font-semibold text-foreground">{count}</b> 项内容将回到「未归类」，书本身和阅读数据不会丢失。{hasResearch && <br />}</>
            )}
            {hasResearch && (
              <>针对本主题的研究产出（归纳 / 跨书连线 / 综合区）将被<b className="font-semibold text-destructive">永久清除，无法恢复</b>。</>
            )}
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
