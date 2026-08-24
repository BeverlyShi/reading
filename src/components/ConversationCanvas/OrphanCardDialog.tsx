/**
 * OrphanCardDialog.tsx — 孤儿卡处理（卡片引用与关联卡 · 批 3）
 *
 * 孤儿 = 一张收起的卡，指向它的引用文字被删干净了：画布上没有它的节点，也没有任何入口点开它，
 * 等于凭空消失。这时候不能默默留着（用户再也找不到），也不能默默删掉（里面是他写的字），
 * 所以当面问一句：放回画布，还是一并删除。
 *
 * 样式仿 CanvasInner 的删卡确认弹窗，但默认动作是「放回画布」——保住内容是这里的安全侧。
 */
import { FileQuestion } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { useCanvasCardStore } from '@/stores/canvasCardStore';

export function OrphanCardDialog({ cardId, onRestore, onDelete }: {
  cardId: string | null;
  onRestore: (cardId: string) => void;
  onDelete: (cardId: string) => void;
}) {
  const cards = useCanvasCardStore(s => s.cards);
  const title = cards.find(c => c.id === cardId)?.title;

  return (
    <Dialog open={cardId !== null} onOpenChange={() => { /* 只能从两个按钮里选一个，点外面不算 */ }}>
      <DialogContent showCloseButton={false} className="gap-0 rounded-2xl p-6 sm:max-w-[400px]">
        <DialogHeader className="items-center gap-3 text-center">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-muted text-muted-foreground">
              <FileQuestion className="h-[18px] w-[18px]" />
            </span>
            <DialogTitle className="text-base font-semibold">
              「{title || '未命名卡片'}」已经没有入口了
            </DialogTitle>
          </div>
          <DialogDescription className="text-center leading-relaxed">
            它是一张收起的卡片，指向它的引用都没了。放回画布继续用，还是一并删除？
          </DialogDescription>
        </DialogHeader>
        <div className="mt-5 flex justify-center gap-3">
          <Button
            variant="destructive"
            size="lg"
            className="min-w-[96px] rounded-xl"
            onClick={() => { if (cardId) onDelete(cardId); }}
          >
            一并删除
          </Button>
          <Button
            size="lg"
            className="min-w-[96px] rounded-xl"
            onClick={() => { if (cardId) onRestore(cardId); }}
          >
            放回画布
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
