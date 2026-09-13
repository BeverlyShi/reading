/**
 * DeleteFeedDialog — 删源前的确认，管理页与左栏三点菜单共用同一份说辞。
 *
 * 删源连它的条目一起走（repo 里级联），所以话得说在前面：已经收录进「全部资料」的那些不受影响。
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
    toast.success(`已删除《${feed.title}》`);
  };

  return (
    <AlertDialog open={!!feed} onOpenChange={open => { if (!open) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除《{feed?.title}》？</AlertDialogTitle>
          <AlertDialogDescription>
            同时删除它的所有条目。已经收录进「全部资料」的那些不受影响。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => void confirm()}>删除</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
