/**
 * CiteSourceDialog — 斜杠「引用」弹出的来源搜索（照原型 CiteFlow 的弹窗）
 *
 * 只选「从哪里引」：原文、总结、概念、实体，全库都能引，本主题的排在前面（citeSourceGroups）。
 * 选中后弹窗关掉，来源在右侧那一栏打开并进入选取态（光环 + 底部胶囊），用户在原文里真实拖选、
 * 点工具栏的「引用」插入——不再按「第 N 段」盲选（旧的 CiteParagraphPicker 已退役）。
 * ↑↓ 换选中、回车选、Esc 或点外面取消。
 */

import { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import type { Book } from '@/types/book';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { citeSourceGroups, type CiteSourceItem, type CiteSourceKind } from './wikiLinkCandidates';

/** 行首的类型小图形：原文实心圆、总结小方块、概念浅色圆点、实体描边菱形 */
function KindMark({ kind }: { kind: CiteSourceKind }) {
  return (
    <span aria-hidden="true" className="flex size-2 shrink-0 items-center justify-center">
      <span
        className={cn(
          kind === 'book' && 'size-2 rounded-full bg-foreground/85',
          kind === 'summary' && 'size-2 rounded-[2px] bg-foreground/65',
          kind === 'concept' && 'size-1.5 rounded-full bg-muted-foreground/60',
          kind === 'entity' && 'size-1.5 rotate-45 border-[1.5px] border-muted-foreground',
        )}
      />
    </span>
  );
}

export function CiteSourceDialog({ index, books, currentRel, topicRel, onCancel, onPick }: {
  index: WikiIndex;
  books: Book[];
  /** 正在写的这一页：自己不进候选 */
  currentRel: string;
  /** 所在主题：它的内容排在「本主题」一组 */
  topicRel?: string;
  onCancel: () => void;
  onPick: (item: CiteSourceItem) => void;
}) {
  const { t } = useTranslation('editor');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(0);
  const groups = useMemo(
    () => citeSourceGroups({ index, books, currentRel, topicRel, query }),
    [index, books, currentRel, topicRel, query],
  );
  const flat = groups.flatMap(group => group.items);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (flat.length === 0) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setPicked(i => (i + 1) % flat.length); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setPicked(i => (i - 1 + flat.length) % flat.length); }
    if (e.key === 'Enter') { e.preventDefault(); onPick(flat[picked] ?? flat[0]); }
  };

  let row = -1;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center" onKeyDown={onKeyDown}>
      <div className="absolute inset-0 bg-foreground/15" onMouseDown={onCancel} />
      <div
        role="dialog"
        aria-label={t('citeDialog.title')}
        className="relative mt-[14vh] flex w-[520px] max-w-[calc(100vw-32px)] flex-col rounded-xl border border-border bg-background shadow-2xl"
      >
        <div className="flex items-center justify-between px-4 pt-3.5 pb-2.5">
          <div className="text-base font-semibold">{t('citeDialog.title')}</div>
          <button
            type="button"
            aria-label={t('common.close')}
            title={t('common.close')}
            onClick={onCancel}
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        </div>
        <div className="px-4 pb-2.5">
          <label className="flex h-9 items-center gap-2 rounded-md border border-border px-2.5">
            <Search className="size-3 shrink-0 text-muted-foreground" />
            <input
              autoFocus
              value={query}
              spellCheck={false}
              placeholder={t('citeDialog.searchPlaceholder')}
              aria-label={t('citeDialog.searchPlaceholder')}
              onChange={e => { setQuery(e.target.value); setPicked(0); }}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            />
          </label>
        </div>
        <div className="flex max-h-[360px] flex-col overflow-y-auto px-2.5 pb-1.5">
          {groups.length === 0 && <div className="px-2 py-3.5 text-xs text-muted-foreground/70">{t('citeDialog.noMatch')}</div>}
          {groups.map((group, g) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <div className={cn('px-2 pb-1 text-xs text-muted-foreground', g === 0 ? 'pt-1.5' : 'pt-3')}>{group.label}</div>
              {group.items.map(item => {
                row += 1;
                const i = row;
                return (
                  <button
                    key={item.rel}
                    type="button"
                    title={item.title}
                    onMouseDown={e => { e.preventDefault(); onPick(item); }}
                    onMouseEnter={() => setPicked(i)}
                    className={cn(
                      'flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm text-foreground',
                      i === picked && 'bg-muted',
                    )}
                  >
                    <KindMark kind={item.kind} />
                    <span className="min-w-0 flex-1 truncate">{item.title}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{item.detail}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="border-t border-border px-4 py-2.5 text-xs text-muted-foreground">{t('citeDialog.hint')}</div>
      </div>
    </div>
  );
}
