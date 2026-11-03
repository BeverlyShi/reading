/**
 * TopicDescription — 主题首页标题下面的主题说明（主题即文件夹，原型见 .design/topic-folders）。
 *
 * 平时是一段正文，超过三行先折叠、下面给「展开全部」；点一下就地编辑（自动长高的文本框），点到别处保存。
 * 空着时出灰字提示，旁边一个「让助手起草」。助手在这个主题里干活前会先读这段话。
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Sparkles } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

/** 超过这么多字才出「展开全部」（三行大约这么长；只是给按钮一个出不出的门槛） */
const CLAMP_HINT_CHARS = 120;

export function TopicDescription({ text, editable, onChange, onDraft }: {
  text: string;
  editable: boolean;
  onChange: (text: string) => void;
  onDraft?: () => void;
}) {
  const { t } = useTranslation('topics');
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [value, setValue] = useState(text);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { if (!editing) setValue(text); }, [text, editing]);

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
  }, [value, editing]);

  const save = () => {
    setEditing(false);
    const next = value.trim();
    if (next !== text.trim()) onChange(next);
  };

  if (editing) {
    return (
      <textarea
        ref={area}
        autoFocus
        aria-label={t('description.label')}
        value={value}
        placeholder={t('description.placeholder')}
        onChange={event => setValue(event.target.value)}
        onBlur={save}
        onKeyDown={event => {
          if (event.key === 'Escape') { setValue(text); setEditing(false); }
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) save();
        }}
        className="mt-2 -mx-1.5 block w-[calc(100%+12px)] max-w-3xl resize-none overflow-hidden rounded-md bg-hover px-1.5 py-1 text-sm leading-prose text-foreground outline-none placeholder:text-fg-4"
      />
    );
  }

  const empty = !text.trim();
  return (
    <div className="mt-2 max-w-3xl">
      {empty ? (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!editable}
            onClick={() => setEditing(true)}
            className="-mx-1.5 rounded-md px-1.5 py-1 text-left text-sm leading-prose text-fg-4 outline-hidden hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring disabled:hover:bg-transparent"
          >
            {t('description.placeholder')}
          </button>
          {editable && onDraft && (
            <button
              type="button"
              onClick={onDraft}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-muted px-2.5 text-xs text-fg-2 outline-hidden hover:bg-foreground/[0.08] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Sparkles aria-hidden="true" className="size-3" />{t('description.draft')}
            </button>
          )}
        </div>
      ) : (
        <>
          <button
            type="button"
            disabled={!editable}
            title={editable ? t('description.clickToEdit') : undefined}
            onClick={() => setEditing(true)}
            className={cn(
              '-mx-1.5 block w-[calc(100%+12px)] cursor-text rounded-md px-1.5 py-1 text-left text-sm leading-prose whitespace-pre-line text-fg-2 outline-hidden transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent',
              !expanded && 'line-clamp-3',
            )}
          >
            {text}
          </button>
          {text.length > CLAMP_HINT_CHARS && (
            <button
              type="button"
              onClick={() => setExpanded(value => !value)}
              className="mt-1 text-xs text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
            >
              {expanded ? t('description.collapse') : t('description.expand')}
            </button>
          )}
        </>
      )}
    </div>
  );
}
