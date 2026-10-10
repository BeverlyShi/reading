/**
 * TopicDialogs — 主题首页的弹窗：新建主题、删除确认、旧分组迁移；主题工作台的重命名（首页改为原地改名）与删除文档确认。
 * 版式照原型 base.css 的 `.dialog .dlg-h .dlg-sub .dlg-body .dlg-f .opt .cb .chip`，
 * 文案照 home.js 的 `P.modals.newTopic / delTopic / migrate`。
 */

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { LegacyGroup } from '@/services/topics/legacyGroups';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { HOME_STATUS_ORDER, StatusDot, truncateTitle } from './topicVisuals';
import { Trans, useTranslation } from 'react-i18next';

export const DIALOG = 'gap-0 overflow-hidden rounded-xl p-0 sm:max-w-none';
export const TITLE = 'px-5 pt-[18px] pb-1.5 text-sm font-semibold';
export const SUB = 'px-5 pb-3 text-xs leading-[1.65] text-muted-foreground [&_b]:font-semibold [&_b]:text-foreground';
export const FOOT = 'flex items-center justify-end gap-2 border-t border-border px-5 pt-3 pb-4';
export const BTN = 'h-7 px-3 text-xs';
export const GHOST = cn(BTN, 'text-foreground/70');
/** .btn.danger：删除类确认按钮 */
export const DANGER = cn(BTN, 'border-destructive/45 bg-transparent text-destructive hover:bg-destructive/8 hover:text-destructive');

/** .search 样式的单行输入；默认一打开就聚焦并全选，`autoFocus={false}` 的不抢 */
function TitleInput({ value, placeholder, label, autoFocus = true, inputRef, onChange, onSubmit }: {
  value: string;
  placeholder?: string;
  label?: string;
  autoFocus?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const own = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? own;
  useEffect(() => {
    if (!autoFocus) return;
    const t = setTimeout(() => { ref.current?.focus(); ref.current?.select(); }, 0);
    return () => clearTimeout(t);
  }, [autoFocus, ref]);
  return (
    <label className="flex h-9 w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-muted-foreground">
      <input
        ref={ref}
        value={value}
        placeholder={placeholder}
        aria-label={label}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); onSubmit(); }
        }}
        className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}

// ── 新建主题 ────────────────────────────────────────────────────────────────

export function NewTopicDialog({ open, initialStatus, initialTitle = '', onOpenChange, onCreate }: {
  open: boolean;
  initialStatus: QuestionStatus;
  /** 标题框的初始值（放进主题弹窗切过来时带上搜索词） */
  initialTitle?: string;
  onOpenChange: (open: boolean) => void;
  /**
   * 落盘成功返回 true 关窗；失败返回 false，弹窗留着好改一改重试。
   * intro = 主题简介（必填，已 trim），会补进 wiki 根的「主题介绍.md」
   */
  onCreate: (title: string, intro: string, status: QuestionStatus) => Promise<boolean>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <NewTopicBody key={initialStatus} initialStatus={initialStatus} initialTitle={initialTitle} onCancel={() => onOpenChange(false)} onCreate={onCreate} />
      )}
    </Dialog>
  );
}

/**
 * 名称一行、简介一行，都必填；状态三选一。标题下不放说明（订阅信息速递 PRD §2.2）。
 * 名称框回车：简介还空着就跳到简介框，填了就创建。
 */
function NewTopicBody({ initialStatus, initialTitle, onCancel, onCreate }: {
  initialStatus: QuestionStatus;
  initialTitle: string;
  onCancel: () => void;
  onCreate: (title: string, intro: string, status: QuestionStatus) => Promise<boolean>;
}) {
  const { t } = useTranslation('topics');
  const [name, setName] = useState(initialTitle);
  const [intro, setIntro] = useState('');
  const [status, setStatus] = useState(initialStatus);
  const [busy, setBusy] = useState(false);
  const introRef = useRef<HTMLInputElement>(null);
  const title = name.trim();
  const introText = intro.trim();
  const ready = !!title && !!introText;
  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      await onCreate(title, introText, status);
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent showCloseButton={false} aria-describedby={undefined} className={cn(DIALOG, 'w-[420px] max-w-[calc(100%-2rem)]')}>
      <DialogTitle className={cn(TITLE, 'pb-3')}>{t('newTopic')}</DialogTitle>
      <div className="flex flex-col gap-2 px-5 pb-3.5">
        <TitleInput
          value={name}
          label={t('newTopicDialog.nameLabel')}
          placeholder={t('newTopicDialog.namePlaceholder')}
          onChange={setName}
          onSubmit={() => { if (title && !introText) introRef.current?.focus(); else void submit(); }}
        />
        <TitleInput
          value={intro}
          label={t('newTopicDialog.introLabel')}
          placeholder={t('newTopicDialog.introPlaceholder')}
          autoFocus={false}
          inputRef={introRef}
          onChange={setIntro}
          onSubmit={() => void submit()}
        />
        <div className="mt-0.5 flex gap-1.5" role="radiogroup" aria-label={t('menu.status')}>
          {HOME_STATUS_ORDER.map(s => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={status === s}
              onClick={() => setStatus(s)}
              className={cn(
                'inline-flex h-[22px] cursor-pointer items-center gap-[5px] rounded-full px-2 text-[11px] whitespace-nowrap',
                status === s ? 'bg-primary/8 text-primary' : 'bg-muted text-foreground/70 hover:bg-foreground/8 hover:text-foreground',
              )}
            >
              <StatusDot status={s} />
              <span>{STATUS_LABEL[s]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className={FOOT}>
        <Button variant="ghost" className={GHOST} onClick={onCancel}>{t('cancel')}</Button>
        <Button className={BTN} disabled={!ready || busy} onClick={() => void submit()}>{t('newTopicDialog.create')}</Button>
      </div>
    </DialogContent>
  );
}

// ── 重命名 ─────────────────────────────────────────────────────────────────

export function RenameTopicDialog({ title, onOpenChange, onRename }: {
  /** 当前标题；null = 不开 */
  title: string | null;
  onOpenChange: (open: boolean) => void;
  /** 返回错误文案（非法、重名、落盘失败）留在弹窗里；null = 成功 */
  onRename: (title: string) => Promise<string | null>;
}) {
  return (
    <Dialog open={title !== null} onOpenChange={onOpenChange}>
      {title !== null && <RenameBody key={title} initial={title} onCancel={() => onOpenChange(false)} onRename={onRename} />}
    </Dialog>
  );
}

function RenameBody({ initial, onCancel, onRename }: {
  initial: string;
  onCancel: () => void;
  onRename: (title: string) => Promise<string | null>;
}) {
  const { t } = useTranslation('topics');
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = name.trim();
  const submit = async () => {
    if (!title || busy) return;
    setBusy(true);
    try {
      setError(await onRename(title));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogContent showCloseButton={false} className={cn(DIALOG, 'w-[420px] max-w-[calc(100%-2rem)]')}>
      <DialogTitle className={TITLE}>{t('renameDialog.title')}</DialogTitle>
      <DialogDescription className={SUB}>{t('renameDialog.description')}</DialogDescription>
      <div className="px-5 pb-3.5">
        <TitleInput value={name} onChange={value => { setName(value); setError(null); }} onSubmit={() => void submit()} />
        {error && <p role="alert" className="mt-2 text-[11px] text-destructive">{error}</p>}
      </div>
      <div className={FOOT}>
        <Button variant="ghost" className={GHOST} onClick={onCancel}>{t('cancel')}</Button>
        <Button className={BTN} disabled={!title || busy} onClick={() => void submit()}>{t('menu.rename')}</Button>
      </div>
    </DialogContent>
  );
}

// ── 删除确认 ────────────────────────────────────────────────────────────────

/** 多选删除时弹窗里列出的标题数，再多的并成「以及另外 N 个」 */
const LISTED_TITLES = 4;

export function DeleteTopicDialog({ target, busy, onOpenChange, onConfirm }: {
  /**
   * 待删主题与弹窗里的三个数；null = 不开。多个主题时三个数是汇总：
   * 文档按 rel 去重、资料与回到未归类的资料按书去重。
   */
  target: { titles: string[]; outputs: number; materials: number; exclusive: number } | null;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation('topics');
  const many = !!target && target.titles.length > 1;
  let body: ReactNode = null;
  if (target) {
    body = (
      <>
        {target.outputs > 0 && <Trans t={t} i18nKey="deleteDialog.outputs" count={target.outputs} components={{ b: <b /> }} />}
        {target.exclusive > 0 ? (
          <Trans
            t={t}
            i18nKey={many ? 'deleteDialog.materialsManyExclusive' : 'deleteDialog.materialsOneExclusive'}
            count={target.materials}
            values={{ exclusive: target.exclusive }}
            components={{ b: <b /> }}
          />
        ) : (
          <Trans
            t={t}
            i18nKey={many ? 'deleteDialog.materialsMany' : 'deleteDialog.materialsOne'}
            count={target.materials}
            components={{ b: <b /> }}
          />
        )}
      </>
    );
  }
  const listed = target ? target.titles.slice(0, LISTED_TITLES) : [];
  const rest = target ? target.titles.length - listed.length : 0;
  return (
    <AlertDialog open={target !== null} onOpenChange={open => { if (!busy) onOpenChange(open); }}>
      <AlertDialogContent className={cn(DIALOG, 'w-[440px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[440px]')}>
        <AlertDialogTitle className={TITLE}>
          {many
            ? t('deleteDialog.titleMany', { count: target!.titles.length })
            : t('deleteDialog.titleOne', { title: target ? truncateTitle(target.titles[0] ?? '', 18) : '' })}
        </AlertDialogTitle>
        {many && (
          <ul aria-label={t('deleteDialog.listLabel')} className="mx-5 mb-2.5 flex flex-col gap-1 rounded-lg bg-muted px-3 py-2 text-xs">
            {listed.map((title, i) => (
              <li key={`${i}-${title}`} className="truncate">{truncateTitle(title, 28)}</li>
            ))}
            {rest > 0 && <li className="text-muted-foreground">{t('deleteDialog.rest', { count: rest })}</li>}
          </ul>
        )}
        <AlertDialogDescription className={SUB}>{body}</AlertDialogDescription>
        <div className={FOOT}>
          <AlertDialogCancel variant="ghost" className={GHOST} disabled={busy}>{t('cancel')}</AlertDialogCancel>
          <Button
            variant="outline"
            disabled={busy}
            onClick={onConfirm}
            className={DANGER}
          >
            {busy ? t('deleting') : t('menu.delete')}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** 删除工作台里的一篇文档：只删这个文件，链到它的页面不跟着改 */
export function DeleteOutputDialog({ target, busy, onOpenChange, onConfirm }: {
  /** 待删文档与链到它的页面数（去重、不含它自己）；null = 不开 */
  target: { title: string; backlinks: number } | null;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation('topics');
  return (
    <AlertDialog open={target !== null} onOpenChange={open => { if (!busy) onOpenChange(open); }}>
      <AlertDialogContent className={cn(DIALOG, 'w-[440px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[440px]')}>
        <AlertDialogTitle className={TITLE}>{t('deleteOutput.title', { title: target ? truncateTitle(target.title, 18) : '' })}</AlertDialogTitle>
        <AlertDialogDescription className={SUB}>
          {t('deleteOutput.irreversible')}
          {target && target.backlinks > 0 && t('deleteOutput.backlinks', { count: target.backlinks })}
        </AlertDialogDescription>
        <div className={FOOT}>
          <AlertDialogCancel variant="ghost" className={GHOST} disabled={busy}>{t('cancel')}</AlertDialogCancel>
          <Button
            variant="outline"
            disabled={busy}
            onClick={onConfirm}
            className={DANGER}
          >
            {busy ? t('deleting') : t('delete')}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ── 旧分组迁移 ──────────────────────────────────────────────────────────────

export function MigrateGroupsDialog({ open, groups, onOpenChange, onConfirm }: {
  open: boolean;
  groups: LegacyGroup[];
  onOpenChange: (open: boolean) => void;
  onConfirm: (groupIds: string[]) => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <MigrateBody groups={groups} onCancel={() => onOpenChange(false)} onConfirm={onConfirm} />}
    </Dialog>
  );
}

function MigrateBody({ groups, onCancel, onConfirm }: {
  groups: LegacyGroup[];
  onCancel: () => void;
  onConfirm: (groupIds: string[]) => Promise<void>;
}) {
  const { t } = useTranslation('topics');
  const [picked, setPicked] = useState(() => groups.filter(g => g.bookIds.length > 0).map(g => g.id));
  const [busy, setBusy] = useState(false);
  const toggle = (id: string) => setPicked(list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]));
  const submit = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    try {
      await onConfirm(picked);
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogContent showCloseButton={false} className={cn(DIALOG, 'flex max-h-[80vh] w-[480px] max-w-[calc(100%-2rem)] flex-col')}>
      <DialogTitle className={TITLE}>{t('migrateGroups.title')}</DialogTitle>
      <DialogDescription className={SUB}>
        {t('migrateGroups.description')}
      </DialogDescription>
      <div className="min-h-0 overflow-auto px-3 pt-1 pb-2">
        {groups.map(group => {
          const on = picked.includes(group.id);
          return (
            <button
              key={group.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => toggle(group.id)}
              className="flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted"
            >
              <span className={cn(
                'flex size-4 shrink-0 items-center justify-center rounded-[4px] border text-primary-foreground',
                on ? 'border-primary bg-primary' : 'border-foreground/20 bg-background',
              )}>
                {on && <Check className="size-2.5" />}
              </span>
              <span className="min-w-0 flex-1 truncate">{group.name}</span>
              {!group.bookIds.length && <span className="text-[11px] text-muted-foreground">{t('migrateGroups.empty')}</span>}
            </button>
          );
        })}
      </div>
      <div className={FOOT}>
        <Button variant="ghost" className={GHOST} onClick={onCancel}>{t('cancel')}</Button>
        <Button className={BTN} disabled={!picked.length || busy} onClick={() => void submit()}>{t('migrateGroups.confirm')}</Button>
      </div>
    </DialogContent>
  );
}
