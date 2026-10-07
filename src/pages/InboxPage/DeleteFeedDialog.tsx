/**
 * DeleteFeedDialog — 取消订阅前的确认：发现页「已订阅」表格的 ⋯ 菜单、分类卡片的「已订阅」按钮、
 * 订阅表格的行 ⋯ 与底部浮条共用同一份说辞。一次可以是一个源，也可以是勾选的好几个。
 *
 * 取消订阅＝删源，连它的条目一起走（repo 里级联），所以话得说在前面：已经收录进「全部资料」的那些不受影响。
 * 删了就回不来，不给撤销，只走这道确认。
 */
import { useRef } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useInboxStore } from '@/stores/inboxStore';
import type { Feed } from '@/services/feed/types';

export function DeleteFeedDialog({ feeds, onClose, onDeleted }: {
  /** 要取消订阅的源；空数组 = 弹窗关着。 */
  feeds: Feed[];
  onClose: () => void;
  /** 确认并删完之后（浮条用它清掉选择） */
  onDeleted?: () => void;
}) {
  const deleteFeed = useInboxStore(s => s.deleteFeed);
  const deleteFeeds = useInboxStore(s => s.deleteFeeds);
  // 关窗动画期间 feeds 已经清空，标题沿用上一次的，别闪成空白
  const shown = useRef(feeds);
  if (feeds.length) shown.current = feeds;
  const list = shown.current;
  const single = list.length === 1 ? list[0] : null;

  const confirm = async () => {
    if (!feeds.length) return;
    const targets = feeds;
    onClose();
    if (targets.length === 1) {
      await deleteFeed(targets[0].id);
      toast.success(`已取消订阅《${targets[0].title}》`);
    } else {
      await deleteFeeds(targets.map(feed => feed.id));
      toast.success(`已取消订阅 ${targets.length} 个订阅源`);
    }
    onDeleted?.();
  };

  return (
    <AlertDialog open={feeds.length > 0} onOpenChange={open => { if (!open) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {single ? `取消订阅《${single.title}》？` : `取消订阅这 ${list.length} 个订阅源？`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {single ? '会同时删除它的所有条目。' : '会同时删除它们的所有条目。'}已经收录进「全部资料」的那些不受影响。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => void confirm()}>取消订阅</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
