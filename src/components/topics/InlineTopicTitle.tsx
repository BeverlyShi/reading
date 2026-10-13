/**
 * InlineTopicTitle — 主题首页三种布局共用的「点名字原地改名」（照已验收原型：像表格单元格一样）。
 *
 * 显示态：一个按钮包着标题文字，悬停出浅灰底 + 1px 内描边（负 margin 抵消内边距，文字不位移），点它进入编辑。
 * 编辑态：输入框原地替换，自动聚焦并全选；输入时实时校验（空 / 不合法 / 重名），有错红框 + 下方小字（绝对定位，不撑开布局）。
 * 回车提交（输入法组字中不算）：没改或为空 = 取消，校验不过留在编辑态，提交中输入框禁用、右侧小转圈，
 * 失败显示错误留在编辑态，成功由父组件把 editing 置回 false。Esc 取消。
 * 失焦：有改动且合法 = 提交，有错或为空 = 静默还原，没改动 = 取消；提交中失焦不处理。
 * 编辑态的点击 / 按下 / 按键都不往外冒泡，免得触发行或卡片的打开、拖拽。
 *
 * OpenTopicButton：标题旁悬停才出现的「打开 ↗」小按钮（列表行用），是键盘可达的打开入口。
 */

import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { ArrowUpRight, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useTranslation } from 'react-i18next';

const stop = (event: SyntheticEvent) => event.stopPropagation();

export function InlineTopicTitle({
  title, editing, onStartEdit, validate, onCommit, onCancel,
  className, inputClassName, editClassName, children,
}: {
  title: string;
  editing: boolean;
  onStartEdit: () => void;
  /** 同步校验：返回错误文案，合法返回 null */
  validate: (next: string) => string | null;
  /** 真正改名：返回错误文案（落盘失败等），成功返回 null */
  onCommit: (next: string) => Promise<string | null>;
  onCancel: () => void;
  /** 显示态按钮的样式（截断 / 两行省略、字号等） */
  className?: string;
  /** 编辑态输入框的样式（高度等） */
  inputClassName?: string;
  /** 编辑态外层的样式 */
  editClassName?: string;
  /** 标题前的小件（状态圈、图钉），显示态与编辑态都放在标题 / 输入框前面 */
  children?: ReactNode;
}) {
  const { t } = useTranslation('topics');
  if (editing) {
    return (
      <TitleEditor
        title={title}
        validate={validate}
        onCommit={onCommit}
        onCancel={onCancel}
        inputClassName={inputClassName}
        className={editClassName}
      >
        {children}
      </TitleEditor>
    );
  }
  return (
    <button
      type="button"
      title={title}
      aria-label={t('inlineTitle.rename', { title })}
      onClick={event => {
        event.stopPropagation();
        onStartEdit();
      }}
      className={cn(
        '-mx-1.5 min-w-0 cursor-text rounded-[6px] px-1.5 text-left outline-hidden hover:bg-muted hover:shadow-[inset_0_0_0_1px_var(--border)] focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
    >
      {children}
      {title}
    </button>
  );
}

function TitleEditor({ title, validate, onCommit, onCancel, inputClassName, className, children }: {
  title: string;
  validate: (next: string) => string | null;
  onCommit: (next: string) => Promise<string | null>;
  onCancel: () => void;
  inputClassName?: string;
  className?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation('topics');
  const inputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const [draft, setDraft] = useState(title);
  const [busy, setBusy] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const next = draft.trim();
  const changed = next !== title;
  const error = commitError ?? (changed ? validate(next) : null);

  const commit = async () => {
    if (busyRef.current) return;
    if (!changed || !next) { onCancel(); return; }
    if (validate(next)) return;
    busyRef.current = true;
    setBusy(true);
    let failed: string | null = null;
    try {
      failed = await onCommit(next);
    } catch (e) {
      failed = e instanceof Error ? e.message : t('inlineTitle.renameFailed');
    }
    // 成功时父组件已把 editing 置回 false、本组件随之卸载，不再动 state
    if (failed === null) return;
    busyRef.current = false;
    setBusy(false);
    setCommitError(failed);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  return (
    <span
      className={cn('relative flex min-w-0 items-center', className)}
      onClick={stop}
      onMouseDown={stop}
      onKeyDown={stop}
    >
      {children}
      <span className="relative block min-w-0 flex-1">
        <input
          ref={inputRef}
          value={draft}
          disabled={busy}
          aria-label={t('inlineTitle.nameLabel')}
          aria-invalid={!!error}
          onChange={event => {
            setDraft(event.target.value);
            setCommitError(null);
          }}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.key === 'Escape') {
              event.preventDefault();
              if (!busyRef.current) onCancel();
              return;
            }
            if (event.key !== 'Enter') return;
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            void commit();
          }}
          onBlur={() => {
            if (busyRef.current) return;
            if (error || !next || !changed) { onCancel(); return; }
            void commit();
          }}
          className={cn(
            '-mx-1.5 block w-[calc(100%+12px)] min-w-0 rounded-[6px] border border-primary/60 bg-background px-1.5 text-foreground outline-none [font:inherit] shadow-[0_0_0_2px_color-mix(in_oklab,var(--primary)_15%,transparent)] disabled:opacity-70',
            busy && 'pr-6',
            error && 'border-destructive shadow-[0_0_0_2px_color-mix(in_oklab,var(--destructive)_15%,transparent)]',
            inputClassName,
          )}
        />
        {busy && (
          <Loader2
            aria-label={t('inlineTitle.renaming')}
            className="absolute top-1/2 right-0 size-3 -translate-y-1/2 animate-spin text-muted-foreground"
          />
        )}
        {error && (
          <span
            role="alert"
            className="absolute top-full left-0 z-20 mt-1 max-w-[280px] rounded-md bg-background px-1.5 py-0.5 text-[11px] leading-snug font-normal text-destructive shadow-[0_2px_8px_rgba(0,0,0,.08)] ring-1 ring-destructive/25"
          >
            {error}
          </span>
        )}
      </span>
    </span>
  );
}

/** 「打开 ↗」：悬停（由调用方的 group-hover 类控制）或键盘聚焦时显示 */
export function OpenTopicButton({ title, onOpen, className }: {
  title: string;
  onOpen: () => void;
  /** 一般传 `group-hover/row:opacity-100` 之类的显隐类 */
  className?: string;
}) {
  const { t } = useTranslation('topics');
  return (
    <button
      type="button"
      aria-label={t('inlineTitle.openNamed', { title })}
      onClick={event => {
        event.stopPropagation();
        onOpen();
      }}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md border border-border bg-background pr-1 pl-1.5 text-[11px] font-normal text-muted-foreground opacity-0 outline-hidden transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
    >
      {t('open')}
      <ArrowUpRight aria-hidden="true" className="size-2.5" />
    </button>
  );
}
