/**
 * PhotoSelectionBar — 照片集页面多选时的底部浮条（照原型 PhotoView `.selbar`）。
 *
 * 挂在页面滚动容器外层（相对定位）的底部居中，不随滚动走；不显示选了几张。
 * 复制 · AI 伴读（占位）· 放进总结页（主钮 = 新建；▾ 列本主题已有的总结页）· 删除 · | · ✕。
 * 放进总结页成功后：开 / 切到那篇标签，选中的前三张缩成一叠从浮条飞到那个标签、标签闪一下，toast 带「打开」。
 * 删除走确认框：照片真删（文件与行），视频只是不再出现在这个照片集。
 * 开合由 open 驱动：上浮 300ms 进场，收起时下沉淡出 200ms 再卸（motion-rise）；退场途中照着最后一次的选中画
 * （不会因为选中清空而把「复制」等按钮变灰），也不接点击。
 */

import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ChevronDown, Copy, FilePlus, Sparkles, Trash2, X } from '@/components/ui/icons';
import i18n from '@/i18n';
import { cn } from '@/lib/utils';
import { MOTION, usePresence } from '@/lib/motion';
import { photoUrl, type Photo } from '@/services/photoService';
import { putPhotosIntoSummary } from '@/services/photos/putIntoSummary';
import { buildNameIndex, resolveName } from '@/services/wiki/pageView';
import { pageTitleFromRel } from '@/services/wiki/refClipboard';
import { usePhotoStore } from '@/stores/photoStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { DANGER, DIALOG, FOOT, GHOST, SUB, TITLE } from '@/components/topics/TopicDialogs';
import { MENU_ITEM } from '@/components/topics/TopicActionsMenu';
import { useWikiStructure } from '@/hooks/data';

const BAR_BTN = 'inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs whitespace-nowrap outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50';

const FLY_MS = 750;
const FLASH_MS = 600;

const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** 选中照片 → 剪贴板：html 是一行一张 <img>，纯文本是文件路径一行一个；写不了 html 就退回纯文本 */
async function copyPhotos(photos: Photo[]): Promise<void> {
  const html = photos.map(p => `<img src="${escapeAttr(photoUrl(p.filePath))}" alt="${escapeAttr(p.fileName)}">`).join('\n');
  const plain = photos.map(p => p.filePath).join('\n');
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) throw new Error('no clipboard.write');
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([plain], { type: 'text/plain' }),
    })]);
  } catch {
    await navigator.clipboard.writeText(plain);
  }
}

const nextFrame = () => new Promise<void>(resolve => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
  else setTimeout(resolve, 16);
});

/** 一叠缩略图（最多三张，各带白边、轻微旋转）从 from 的中心飞到 target，缩到 0.22 并淡出，结束移除 */
async function flyStack(srcs: string[], from: DOMRect, target: Element | null): Promise<void> {
  if (srcs.length === 0 || typeof document === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const strip = target ?? document.querySelector('[data-tab-strip]');
  const to = strip?.getBoundingClientRect();
  // 落点：标签的中心；找不到标签就落到标签条顶部中点
  const toX = to ? to.left + to.width / 2 : window.innerWidth / 2;
  const toY = to ? (target ? to.top + to.height / 2 : to.top) : 0;
  const fromX = from.left + from.width / 2;
  const fromY = from.top - 48;

  const fly = document.createElement('div');
  fly.setAttribute('aria-hidden', 'true');
  fly.className = 'pointer-events-none fixed z-[65] size-[84px]';
  fly.style.left = `${fromX - 42}px`;
  fly.style.top = `${fromY - 42}px`;
  const tilts = ['-rotate-[8deg]', 'rotate-[5deg]', ''];
  srcs.slice(0, 3).forEach((src, i) => {
    const card = document.createElement('span');
    card.className = cn('absolute inset-0 overflow-hidden rounded-md border-2 border-white bg-muted shadow-[0_6px_18px_rgba(0,0,0,.18)]', tilts[i]);
    const img = document.createElement('img');
    img.src = src;
    img.alt = '';
    img.className = 'size-full object-cover';
    card.appendChild(img);
    fly.appendChild(card);
  });
  document.body.appendChild(fly);
  try {
    if (typeof fly.animate !== 'function') return;
    const dx = toX - fromX;
    const dy = toY - fromY;
    await fly.animate([
      { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      { opacity: 1, offset: 0.7 },
      { transform: `translate(${dx}px, ${dy}px) scale(.22)`, opacity: 0 },
    ], { duration: FLY_MS, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'forwards' }).finished;
  } catch {
    // 动画被打断不影响结果
  } finally {
    fly.remove();
  }
}

/** 标签闪一下：底色 muted → 透明（App.css 的 .tab-flash） */
function flashTab(el: Element | null): void {
  if (!(el instanceof HTMLElement)) return;
  el.classList.remove('tab-flash');
  void el.offsetWidth;
  el.classList.add('tab-flash');
  window.setTimeout(() => el.classList.remove('tab-flash'), FLASH_MS + 100);
}

export function PhotoSelectionBar({ open, albumId, photos: livePhotos, videoBookIds: liveVideos, topicRel, onOpenPage, tabElementFor, onClear }: {
  /** 在多选中（浮条该露出来） */
  open: boolean;
  albumId: string;
  /** 选中的照片（页面顺序） */
  photos: Photo[];
  /** 选中的视频（音视频原文 id） */
  videoBookIds: string[];
  /** 照片集所在主题；没有（未归类）= 放进总结页不可用 */
  topicRel?: string;
  /** 开 / 切到那篇总结页的标签 */
  onOpenPage?: (rel: string) => void;
  /** rel 对应的标签元素（飞入动效的落点）；不给或找不到就飞到标签条 */
  tabElementFor?: (rel: string) => Element | null;
  onClear: () => void;
}) {
  const { t } = useTranslation('photos');
  const index = useWikiStructure();
  const barRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const { mounted, state } = usePresence(open, MOTION.exitPanel);
  // 收起时外面的选中多半已清空：退场那 200ms 沿用打开时最后一次的选中
  const [kept, setKept] = useState({ photos: livePhotos, videoBookIds: liveVideos });
  if (open && (kept.photos !== livePhotos || kept.videoBookIds !== liveVideos)) {
    setKept({ photos: livePhotos, videoBookIds: liveVideos });
  }
  const { photos, videoBookIds } = open ? { photos: livePhotos, videoBookIds: liveVideos } : kept;

  /** 本主题的总结页，最近编辑在前 */
  // 浮条没挂着（没在多选）就不算：组件现在常驻，索引一变不该白算一遍
  const summaries = useMemo(() => {
    if (!topicRel || !mounted) return [];
    const names = buildNameIndex(index);
    return index.byType.output
      .filter(page => page.topic && resolveName(names, page.topic, page.type, page.rel)?.rel === topicRel)
      .sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));
  }, [index, topicRel, mounted]);

  const noPhotos = photos.length === 0;
  const putDisabled = !topicRel || noPhotos || busy;
  const putTitle = !topicRel ? t('toolbar.needTopic') : undefined;

  const copy = async () => {
    try {
      await copyPhotos(photos);
      toast(t('toolbar.copied', { count: photos.length }));
    } catch {
      toast.error(t('toolbar.copyFailed'));
    }
  };

  const putInto = async (target: 'new' | { rel: string }) => {
    if (!topicRel) {
      toast(t('toolbar.needTopic'));
      return;
    }
    if (noPhotos || busy) return;
    const from = barRef.current?.getBoundingClientRect() ?? new DOMRect(window.innerWidth / 2, window.innerHeight - 60, 0, 0);
    const srcs = photos.slice(0, 3).map(p => photoUrl(p.thumbPath ?? p.filePath));
    let rel: string;
    setBusy(true);
    try {
      rel = await putPhotosIntoSummary({ albumId, photoIds: photos.map(p => p.id), target, topicRel });
    } catch (err) {
      console.warn('[PhotoSelectionBar] put into summary', err);
      toast.error(t('toolbar.putIntoFailed'));
      return;
    } finally {
      setBusy(false);
    }
    onClear();
    onOpenPage?.(rel);
    // 等新标签画出来再找落点
    await nextFrame();
    await nextFrame();
    const tab = tabElementFor?.(rel) ?? null;
    await flyStack(srcs, from, tab);
    flashTab(tab);
    const title = useWikiIndexStore.getState().index.byRel.get(rel)?.title ?? pageTitleFromRel(rel);
    toast(
      i18n.t('photos:toolbar.putIntoDone', { title }),
      onOpenPage ? { action: { label: i18n.t('photos:toolbar.open'), onClick: () => onOpenPage(rel) } } : undefined,
    );
  };

  if (!mounted) return null;

  return (
    <>
      <div
        ref={barRef}
        role="toolbar"
        aria-label={t('toolbar.label')}
        data-state={state}
        className="motion-rise absolute bottom-7 left-1/2 z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-border bg-background p-1 shadow-lg"
      >
        <button type="button" className={BAR_BTN} disabled={noPhotos} onClick={() => void copy()}>
          <Copy aria-hidden="true" className="size-3 text-muted-foreground" />
          {t('toolbar.copy')}
        </button>
        <button type="button" className={BAR_BTN} onClick={() => toast(t('toolbar.aiLater'))}>
          <Sparkles aria-hidden="true" className="size-3 text-muted-foreground" />
          {t('toolbar.aiCompanion')}
        </button>
        <span className="inline-flex items-center" title={putTitle}>
          <button type="button" className={BAR_BTN} disabled={putDisabled} onClick={() => void putInto('new')}>
            <FilePlus aria-hidden="true" className="size-3 text-muted-foreground" />
            {t('toolbar.putInto')}
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={t('toolbar.putIntoExisting')}
              disabled={putDisabled}
              className={cn(BAR_BTN, 'px-1.5 aria-expanded:bg-muted')}
            >
              <ChevronDown aria-hidden="true" className="size-2.5 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="center" sideOffset={8} className="w-auto max-w-[280px] min-w-[180px]">
              <DropdownMenuItem className={MENU_ITEM} onClick={() => void putInto('new')}>
                <FilePlus aria-hidden="true" className="size-3" />
                {t('toolbar.putIntoNew')}
              </DropdownMenuItem>
              {summaries.length > 0 && <DropdownMenuSeparator />}
              {summaries.map(page => (
                <DropdownMenuItem key={page.rel} className={MENU_ITEM} onClick={() => void putInto({ rel: page.rel })}>
                  <span className="min-w-0 flex-1 truncate">{page.title}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
        <button
          type="button"
          className={cn(BAR_BTN, 'text-destructive hover:bg-destructive/8')}
          onClick={() => setConfirming(true)}
        >
          <Trash2 aria-hidden="true" className="size-3" />
          {t('toolbar.delete')}
        </button>
        <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-border" />
        <button
          type="button"
          aria-label={t('select.clear')}
          title={t('select.clearHint')}
          onClick={onClear}
          className="grid size-7 place-items-center rounded-lg text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X aria-hidden="true" className="size-3" />
        </button>
      </div>
      <PhotoDeleteDialog
        open={confirming}
        albumId={albumId}
        photoIds={photos.map(p => p.id)}
        videoBookIds={videoBookIds}
        onOpenChange={setConfirming}
        onDeleted={onClear}
      />
    </>
  );
}

/** 删除确认：只照片 / 只视频 / 都有三种标题；照片真删，视频只移除在这个照片集里的引用 */
function PhotoDeleteDialog({ open, albumId, photoIds, videoBookIds, onOpenChange, onDeleted }: {
  open: boolean;
  albumId: string;
  photoIds: string[];
  videoBookIds: string[];
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation('photos');
  const deletePhotos = usePhotoStore(s => s.deletePhotos);
  const [busy, setBusy] = useState(false);
  const nPhotos = photoIds.length;
  const nVideos = videoBookIds.length;

  const title = nPhotos > 0 && nVideos > 0
    ? t('delete.titleBoth', { count: nPhotos, videos: nVideos })
    : nPhotos > 0 ? t('delete.titlePhotos', { count: nPhotos }) : t('delete.titleVideos', { count: nVideos });

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await deletePhotos({ albumId, photoIds, videoBookIds });
      onOpenChange(false);
      if (nPhotos > 0) toast(t('delete.donePhotos', { count: nPhotos }));
      if (nVideos > 0) toast(t('delete.doneVideos', { count: nVideos }));
      onDeleted();
    } catch (err) {
      console.warn('[PhotoSelectionBar] delete photos', err);
      toast.error(t('delete.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={open && nPhotos + nVideos > 0} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
      <AlertDialogContent className={cn(DIALOG, 'w-[440px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[440px]')}>
        <AlertDialogTitle className={TITLE}>{title}</AlertDialogTitle>
        <AlertDialogDescription className={SUB}>
          {nPhotos > 0 && t('delete.linePhotos')}
          {nPhotos > 0 && nVideos > 0 && <br />}
          {nVideos > 0 && t('delete.lineVideos')}
        </AlertDialogDescription>
        <div className={FOOT}>
          <AlertDialogCancel variant="ghost" className={GHOST} disabled={busy}>{t('delete.cancel')}</AlertDialogCancel>
          <Button variant="outline" disabled={busy} onClick={() => void confirm()} className={DANGER}>
            {busy ? t('delete.deleting') : nPhotos > 0 ? t('delete.confirm') : t('delete.confirmVideos')}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
