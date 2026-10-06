/**
 * DeleteFeedDialog — 取消订阅前的确认，发现页「已订阅」表格的 ⋯ 菜单与分类卡片的「已订阅」按钮共用同一份说辞。
 *
 * 取消订阅＝删源，连它的条目一起走（repo 里级联），所以话得说在前面：已经收录进「全部资料」的那些不受影响。
 */
import { toast } from 'sonner';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useInboxStore } from '@/stores/inboxStore';
import type { Feed } from '@/services/feed/types';

export function DeleteFeedDialog({ feed, onClose }: {
  /** 要删的那个源；null = 弹窗关着。 */
  feed: Feed | null;
  onClose: () => void;
}) {
  const deleteFeed = useInboxStore(s => s.deleteFeed);

  const confirm = async () => {
    if (!feed) return;
    onClose();
    await deleteFeed(feed.id);
    toast.success(`已取消订阅《${feed.title}》`);
  };

  return (
    <AlertDialog open={!!feed} onOpenChange={open => { if (!open) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>取消订阅《{feed?.title}》？</AlertDialogTitle>
          <AlertDialogDescription>
            会同时删除它的所有条目。已经收录进「全部资料」的那些不受影响。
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
