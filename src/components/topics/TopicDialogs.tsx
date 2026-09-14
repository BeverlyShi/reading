/**
 * TopicDialogs — 主题首页的弹窗：新建主题、重命名、删除确认、旧分组迁移；主题工作区的删除产出、删除研究笔记确认。
 * 版式照原型 base.css 的 `.dialog .dlg-h .dlg-sub .dlg-body .dlg-f .opt .cb .chip`，
 * 文案照 home.js 的 `P.modals.newTopic / delTopic / migrate`。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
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

export const DIALOG = 'gap-0 overflow-hidden rounded-xl p-0 sm:max-w-none';
export const TITLE = 'px-5 pt-[18px] pb-1.5 text-base font-semibold';
export const SUB = 'px-5 pb-3 text-[13px] leading-[1.65] text-muted-foreground [&_b]:font-medium [&_b]:text-foreground';
export const FOOT = 'flex items-center justify-end gap-2 border-t border-border px-5 pt-3 pb-4';
export const BTN = 'h-8 px-3 text-[13px]';
export const GHOST = cn(BTN, 'text-foreground/70');
/** .btn.danger：删除类确认按钮 */
export const DANGER = cn(BTN, 'border-destructive/45 bg-transparent text-destructive hover:bg-destructive/8 hover:text-destructive');

/** .search 样式的单行输入 */
function TitleInput({ value, placeholder, onChange, onSubmit }: {
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = setTimeout(() => { ref.current?.focus(); ref.current?.select(); }, 0);
    return () => clearTimeout(t);
  }, []);
  return (
    <label className="flex h-9 w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-muted-foreground">
      <input
        ref={ref}
        value={value}
        placeholder={placeholder}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); onSubmit(); }
        }}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}

// ── 新建主题 ────────────────────────────────────────────────────────────────

export function NewTopicDialog({ open, initialStatus, initialTitle = '', bookIds, onOpenChange, onCreate }: {
  open: boolean;
  initialStatus: QuestionStatus;
  /** 标题框的初始值（放进主题弹窗切过来时带上搜索词） */
  initialTitle?: string;
  /** 创建后要放进去的资料（批 3 的「新建主题并放入」用）；不传就是空主题 */
  bookIds?: string[];
  onOpenChange: (open: boolean) => void;
  /** 落盘成功返回 true 关窗；失败返回 false，弹窗留着好改一改重试 */
  onCreate: (title: string, status: QuestionStatus) => Promise<boolean>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <NewTopicBody key={initialStatus} initialStatus={initialStatus} initialTitle={initialTitle} bookIds={bookIds} onCancel={() => onOpenChange(false)} onCreate={onCreate} />
      )}
    </Dialog>
  );
}

function NewTopicBody({ initialStatus, initialTitle, bookIds, onCancel, onCreate }: {
  initialStatus: QuestionStatus;
  initialTitle: string;
  bookIds?: string[];
  onCancel: () => void;
  onCreate: (title: string, status: QuestionStatus) => Promise<boolean>;
}) {
  const [name, setName] = useState(initialTitle);
  const [status, setStatus] = useState(initialStatus);
  const [busy, setBusy] = useState(false);
  const title = name.trim();
  const submit = async () => {
    if (!title || busy) return;
    setBusy(true);
    try {
      await onCreate(title, status);
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent showCloseButton={false} className={cn(DIALOG, 'w-[420px] max-w-[calc(100%-2rem)]')}>
      <DialogTitle className={TITLE}>新建主题</DialogTitle>
      <DialogDescription className={SUB}>
        用一个你想弄清楚的问题来命名。
        {bookIds && <>创建后会放入选中的 <b>{bookIds.length} 份资料</b>。</>}
      </DialogDescription>
      <div className="px-5 pb-3.5">
        <TitleInput value={name} onChange={setName} onSubmit={() => void submit()} placeholder="比如：harness 层是智能的一部分还是临时脚手架" />
        <div className="mt-2.5 flex gap-1.5" role="radiogroup" aria-label="状态">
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
        <Button variant="ghost" className={GHOST} onClick={onCancel}>取消</Button>
        <Button className={BTN} disabled={!title || busy} onClick={() => void submit()}>创建</Button>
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
      <DialogTitle className={TITLE}>重命名主题</DialogTitle>
      <DialogDescription className={SUB}>链到这个主题的页面会一起改过来。</DialogDescription>
      <div className="px-5 pb-3.5">
        <TitleInput value={name} onChange={value => { setName(value); setError(null); }} onSubmit={() => void submit()} />
        {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
      </div>
      <div className={FOOT}>
        <Button variant="ghost" className={GHOST} onClick={onCancel}>取消</Button>
        <Button className={BTN} disabled={!title || busy} onClick={() => void submit()}>重命名</Button>
      </div>
    </DialogContent>
  );
}

// ── 删除确认 ────────────────────────────────────────────────────────────────

export function DeleteTopicDialog({ target, busy, onOpenChange, onConfirm }: {
  /** 待删主题与弹窗里的三个数；null = 不开 */
  target: { title: string; outputs: number; materials: number; exclusive: number } | null;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  let body: ReactNode = null;
  if (target) {
    body = (
      <>
        {'研究笔记'}
        {target.outputs > 0 && <>{'和 '}<b>{target.outputs} 篇产出</b></>}
        {'会一起删除。里面的 '}
        <b>{target.materials} 份资料不会删</b>
        {'，只是不再属于这个主题'}
        {target.exclusive > 0 && `，其中 ${target.exclusive} 份会回到未归类`}
        {'。'}
      </>
    );
  }
  return (
    <AlertDialog open={target !== null} onOpenChange={open => { if (!busy) onOpenChange(open); }}>
      <AlertDialogContent className={cn(DIALOG, 'w-[440px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[440px]')}>
        <AlertDialogTitle className={TITLE}>删除主题「{target ? truncateTitle(target.title, 18) : ''}」？</AlertDialogTitle>
        <AlertDialogDescription className={SUB}>{body}</AlertDialogDescription>
        <div className={FOOT}>
          <AlertDialogCancel variant="ghost" className={GHOST} disabled={busy}>取消</AlertDialogCancel>
          <Button
            variant="outline"
            disabled={busy}
            onClick={onConfirm}
            className={DANGER}
          >
            {busy ? '删除中…' : '删除主题'}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** 删除工作台里的一篇产出：只删这个文件，链到它的页面不跟着改 */
export function DeleteOutputDialog({ target, busy, onOpenChange, onConfirm }: {
  /** 待删产出与链到它的页面数（去重、不含它自己）；null = 不开 */
  target: { title: string; backlinks: number } | null;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={target !== null} onOpenChange={open => { if (!busy) onOpenChange(open); }}>
      <AlertDialogContent className={cn(DIALOG, 'w-[440px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[440px]')}>
        <AlertDialogTitle className={TITLE}>删除产出「{target ? truncateTitle(target.title, 18) : ''}」？</AlertDialogTitle>
        <AlertDialogDescription className={SUB}>
          {'删除后无法在应用里恢复。'}
          {target && target.backlinks > 0 && `有 ${target.backlinks} 个页面链接到它，删除后这些链接会失效。`}
        </AlertDialogDescription>
        <div className={FOOT}>
          <AlertDialogCancel variant="ghost" className={GHOST} disabled={busy}>取消</AlertDialogCancel>
          <Button
            variant="outline"
            disabled={busy}
            onClick={onConfirm}
            className={DANGER}
          >
            {busy ? '删除中…' : '删除'}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** 删除研究笔记：只清空主题正文，主题、资料、产出都留着 */
export function DeleteNoteDialog({ open, unreviewed, busy, onOpenChange, onConfirm }: {
  open: boolean;
  /** 这篇笔记还有未审查的改动：说明里多一句 */
  unreviewed: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
      <AlertDialogContent className={cn(DIALOG, 'w-[440px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[440px]')}>
        <AlertDialogTitle className={TITLE}>删除研究笔记？</AlertDialogTitle>
        <AlertDialogDescription className={SUB}>
          {'笔记里写的内容会被删除，无法在应用里恢复。主题、资料和产出都会保留。'}
          {unreviewed && '笔记里还有未审查的改动，也会一起删除。'}
        </AlertDialogDescription>
        <div className={FOOT}>
          <AlertDialogCancel variant="ghost" className={GHOST} disabled={busy}>取消</AlertDialogCancel>
          <Button
            variant="outline"
            disabled={busy}
            onClick={onConfirm}
            className={DANGER}
          >
            {busy ? '删除中…' : '删除'}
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
      <DialogTitle className={TITLE}>把旧分组转成主题</DialogTitle>
      <DialogDescription className={SUB}>
        勾选的分组会变成「待研究」主题，里面的资料自动放进去，资料本身不移动、不复制。已经在别的主题里的资料，会同时出现在两个主题。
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
              className="flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted"
            >
              <span className={cn(
                'flex size-4 shrink-0 items-center justify-center rounded-[4px] border text-primary-foreground',
                on ? 'border-primary bg-primary' : 'border-foreground/20 bg-background',
              )}>
                {on && <Check className="size-3" />}
              </span>
              <span className="min-w-0 flex-1 truncate">{group.name}</span>
              <span className="text-xs text-muted-foreground">{group.bookIds.length ? `${group.bookIds.length} 份` : '空分组'}</span>
            </button>
          );
        })}
      </div>
      <div className={FOOT}>
        <span className="flex-1 text-xs text-muted-foreground">已选 {picked.length} 个</span>
        <Button variant="ghost" className={GHOST} onClick={onCancel}>取消</Button>
        <Button className={BTN} disabled={!picked.length || busy} onClick={() => void submit()}>转成 {picked.length} 个待研究主题</Button>
      </div>
    </DialogContent>
  );
}
