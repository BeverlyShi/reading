/**
 * NewTopicDialog — 新建主题弹窗（BEV-159 / C）
 *
 * 两个入口共用：① 主题视图工具栏「新建主题」；② 内容卡「⋯ → 移动到主题 → 新建主题并移入」
 * （此时由父级在确认后顺手把书移入，弹窗副标题点明）。新建主题 source='user'（手动管理）。
 */

import { useEffect, useState } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function NewTopicDialog({
  open,
  onOpenChange,
  pendingBookTitle,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** 非空 = 「新建主题并移入」入口，创建后父级把这本书移入 */
  pendingBookTitle?: string | null;
  onConfirm: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (open) { setName(''); setBusy(false); } }, [open]);

  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await onConfirm(name.trim());
      onOpenChange(false);
    } catch {
      // 父级已 toast 错误（如同名主题），保持弹窗打开让用户改名
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>新建主题</DialogTitle>
          <DialogDescription>
            {pendingBookTitle
              ? `创建后会把《${pendingBookTitle}》移入这个主题（手动管理，AI 不覆盖）。`
              : '新建的主题由你手动管理，AI 不会解散或改名。'}
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder="例如：注意力与睡眠 / 认知与决策 / …"
          onKeyDown={e => { if (e.key === 'Enter') void submit(); }}
        />
        <div className="flex justify-end gap-2 mt-1">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>取消</Button>
          <Button size="sm" disabled={!name.trim() || busy} onClick={() => void submit()}>创建</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
