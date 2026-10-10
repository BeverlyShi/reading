/**
 * InputDialog — 单行文本输入的通用弹窗（问题导向知识库 · 批 0a 修）
 *
 * Tauri 的 WKWebView 不支持原生 window.prompt（静默返回 null，点了没反应），
 * 新建问题 / 新建主题 / 重命名主题一律改用这枚弹窗。受控组件：open 由调用方管，
 * 提交把去空白后的值交回 onSubmit，空值不提交；Enter 提交、Esc/取消走 onCancel。
 */

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

export function InputDialog({
  open,
  title,
  placeholder,
  defaultValue = '',
  submitLabel,
  onSubmit,
  onCancel,
}: {
  open: boolean;
  title: string;
  placeholder?: string;
  defaultValue?: string;
  submitLabel?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('app');
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);

  // 每次打开都从 defaultValue 起（重命名带当前名进来），并把光标放进输入框、全选内容
  useEffect(() => {
    if (!open) return;
    setValue(defaultValue);
    const timer = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => clearTimeout(timer);
  }, [open, defaultValue]);

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
  };

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onCancel(); }}>
      <DialogContent showCloseButton={false} className="gap-0 rounded-2xl p-6 sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">{title}</DialogTitle>
        </DialogHeader>

        <Input
          ref={inputRef}
          value={value}
          placeholder={placeholder}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            submit();
          }}
          className="mt-4 h-8"
        />

        <div className="mt-5 flex justify-end gap-3">
          <Button variant="outline" size="lg" className="min-w-[88px] rounded-xl" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button
            size="lg"
            className="min-w-[88px] rounded-xl"
            disabled={!value.trim()}
            onClick={submit}
          >
            {submitLabel ?? t('common.ok')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
