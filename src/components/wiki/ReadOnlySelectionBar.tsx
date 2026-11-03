/**
 * ReadOnlySelectionBar — 只读页面（右栏打开的概念 / 实体、只读标签）里划选后浮出的「引用 · 复制」
 *
 * 可编辑的编辑器用 Tiptap 的 BubbleMenu（EditorBubbleMenu），它只在编辑器有焦点时出——只读视图
 * 拿不到焦点，所以另写这一条：在正文上松开鼠标 / 键盘选完后，DOM 选区落在这只编辑器里就浮在选区上方，
 * 选区折叠或移出去就收起。ProseMirror 在只读时照样同步 DOM 选区，引用与复制都按它的选区算。
 */

import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { Copy, TextQuote } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { AiCompanionIcon } from '@/components/agent/AiCompanionIcon';
import { KEEP_AGENT_OPEN } from '@/services/aiCompanion';

const BTN = 'flex h-6 items-center gap-1 rounded-md px-2 text-xs text-foreground transition-colors hover:bg-muted';

export function ReadOnlySelectionBar({ editor, container, hidden = false, onCite, onAskAi }: {
  editor: Editor | null;
  /** 定位容器（正文那一栏，relative）：工具条按它的坐标摆 */
  container: HTMLElement | null;
  /** 「引用到…」菜单开着时让位 */
  hidden?: boolean;
  /** 不给（待审查页）就不出「引用」 */
  onCite?: () => void;
  /** 「AI 伴读」；不给（不在桌面 app 里）就不出 */
  onAskAi?: () => void;
}) {
  const { t } = useTranslation('editor');
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!editor || !container) return;
    const dom = editor.view.dom;
    const measure = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !selection.toString().trim()) { setPos(null); return; }
      const range = selection.getRangeAt(0);
      if (!dom.contains(range.commonAncestorContainer)) { setPos(null); return; }
      const rect = range.getBoundingClientRect();
      const box = container.getBoundingClientRect();
      setPos({ top: rect.top - box.top - 8, left: rect.left - box.left + rect.width / 2 });
    };
    // 拖选途中不出：松手（或键盘选完）那一下再量
    const settle = () => window.setTimeout(measure, 0);
    const collapse = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) setPos(null);
    };
    dom.addEventListener('mouseup', settle);
    dom.addEventListener('keyup', settle);
    document.addEventListener('selectionchange', collapse);
    return () => {
      dom.removeEventListener('mouseup', settle);
      dom.removeEventListener('keyup', settle);
      document.removeEventListener('selectionchange', collapse);
    };
  }, [editor, container]);

  if (!pos || hidden) return null;

  return (
    <div
      role="toolbar"
      aria-label={t('selectionBar.label')}
      // 点工具条不能把选区抢走
      onMouseDown={e => e.preventDefault()}
      style={{ top: pos.top, left: pos.left }}
      className="absolute z-30 flex -translate-x-1/2 -translate-y-full items-center gap-0.5 rounded-lg border border-border bg-background p-1 shadow-lg"
    >
      {onCite && (
        <>
          <button type="button" className={`${BTN} font-semibold`} onClick={onCite}>
            <TextQuote className="size-3" />{t('selectionBar.cite')}
          </button>
          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
        </>
      )}
      <button
        type="button"
        className={BTN}
        // 走编辑器自己的复制（带出处，见 WikiEditor 的 handleRefCopy）
        onClick={() => { document.execCommand('copy'); setPos(null); }}
      >
        <Copy className="size-3" />{t('selectionBar.copy')}
      </button>
      {onAskAi && (
        <>
          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
          <button type="button" {...KEEP_AGENT_OPEN} className={BTN} onClick={() => { onAskAi(); setPos(null); }}>
            <AiCompanionIcon />{t('selectionBar.ask')}
          </button>
        </>
      )}
    </div>
  );
}
