/**
 * NewProjectDialog — 新建学习项目弹窗（B-1）
 * 自顶向下：输入名 → 创建空项目 → 进空白工作区。
 */

import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function NewProjectDialog({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreate: (name: string) => void;
}) {
  const [name, setName] = useState('');

  const submit = () => {
    onCreate(name);
    setName('');
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>新建学习项目</DialogTitle>
          <DialogDescription>
            自顶向下：先立研究意图，内容后补。创建后直接进入三栏工作区（范围 = 项目）。
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') submit(); }}
          placeholder="例如：注意力与睡眠 / 大语言模型 / …"
        />
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>取消</Button>
          <Button size="sm" onClick={submit}>创建并进入工作区</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
