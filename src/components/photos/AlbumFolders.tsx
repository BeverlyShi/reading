/**
 * AlbumFolders — 主题首页「照片集」一块：每个照片集一张立体文件夹卡，最后一张「新建照片集」。
 *
 * 文件夹造型（背板 / 三张纸 / 前片）是自绘的，样式在 albumFolder.css：悬停前片前倾、纸散开；
 * freshIds 里的卡（刚导入 / 刚新建）播一次照片落进文件夹的动效。纸上贴的是照片集前三张缩略图，
 * 摘要（张数、日期范围、封面）从 photoStore 取，没读过的照片集挂载时补读一次。
 * 改名在卡上原地改：⋯ →「改名」，或新建后直接进入改名态；Enter / 失焦提交、Esc 取消、空名不提交。
 * ⋯ 里还有「删除」：交给调用方弹删除确认（删的是照片集连同里面的照片）。
 * 外面一张卡片框（照原型 TopicAfterImport 的 .card）：卡片头左「照片集」、右「查看全部 ›」（打开本主题资料表格、筛到照片集）。
 * 主题里一个照片集都没有时整块不出，导入第一个照片集后才出现。
 */

import { useEffect, useRef, useState } from 'react';
import { ChevronRight, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Book } from '@/types/book';
import { photoUrl } from '@/services/photoService';
import { usePhotoStore } from '@/stores/photoStore';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { formatDateRange } from './photoDays';
import './albumFolder.css';

/** 名字那一行行尾的 ⋯：不压在文件夹图形上（悬停时纸散开会盖住它，有照片时看不清）；悬停整张卡时出现，菜单开着常驻 */
const MENU_TRIGGER = 'flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-hidden group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:opacity-100 disabled:opacity-0';
const MENU_ITEM = 'min-h-8 gap-2.5 px-2 py-1.5 text-xs';

/** 背板：左上带一个小标签页的文件夹轮廓 */
const BACK_PATH = 'M0 10Q0 0 10 0H42C49 0 49 12 57 12H146Q156 12 156 22V106Q156 116 146 116H10Q0 116 0 106Z';
/** 新建卡的虚线背板：内缩半像素，描边不被裁 */
const NEW_BACK_PATH = 'M1 10Q1 1 10 1H42C49 1 49 13 57 13H146Q155 13 155 22V106Q155 115 146 115H10Q1 115 1 106Z';

export function AlbumFolders({ albums, freshIds, disabled = false, limit, className, onOpen, onCreate, onRename, onDelete, onViewAll }: {
  albums: Book[];
  /** 最多铺几个文件夹（不含「新建照片集」卡）；不传全铺 */
  limit?: number;
  /** 卡片框的外加类名（放进网格时用来占整行） */
  className?: string;
  /** 刚导入 / 刚新建的照片集：播一次落进文件夹的动效 */
  freshIds?: Set<string>;
  disabled?: boolean;
  onOpen: (bookId: string) => void;
  /** 新建一个空照片集，返回它的 id；失败返回 null */
  onCreate?: () => Promise<string | null>;
  onRename: (bookId: string, title: string) => Promise<void>;
  /** ⋯ →「删除」：调用方弹删除确认 */
  onDelete?: (bookId: string) => void;
  /** 卡片头「查看全部」：打开本主题资料表格并筛到照片集 */
  onViewAll?: () => void;
}) {
  const { t } = useTranslation('photos');
  const loadSummaries = usePhotoStore(s => s.loadSummaries);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // 每个照片集只补读一次摘要：读失败也不在渲染里反复重试
  const requested = useRef(new Set<string>());

  const shown = limit === undefined ? albums : albums.slice(0, limit);
  const ids = shown.map(album => album.id).join('\0');
  useEffect(() => {
    const { summaries } = usePhotoStore.getState();
    const missing = ids.split('\0').filter(id => id && !summaries[id] && !requested.current.has(id));
    if (missing.length === 0) return;
    missing.forEach(id => requested.current.add(id));
    void loadSummaries(missing).catch(err => console.warn('[AlbumFolders] load summaries', err));
  }, [ids, loadSummaries]);

  const create = async () => {
    if (!onCreate || creating) return;
    setCreating(true);
    try {
      const id = await onCreate();
      if (id) setRenamingId(id);
    } finally {
      setCreating(false);
    }
  };

  if (albums.length === 0) return null;

  return (
    <section aria-label={t('folders.title')} className={cn('min-w-0 rounded-xl border border-border px-2 pt-2 pb-2.5', className)}>
      <div className="flex h-8 items-center justify-between gap-2 pl-2">
        <h3 className="min-w-0 truncate text-[13px] font-semibold text-foreground">{t('folders.title')}</h3>
        {onViewAll && (
          <button
            type="button"
            onClick={onViewAll}
            className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md px-2 text-xs text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('folders.viewAll')}
            <ChevronRight aria-hidden="true" className="size-2.5" />
          </button>
        )}
      </div>
      <div className="album-folders">
        {shown.map(album => (
          <AlbumFolder
            key={album.id}
            album={album}
            fresh={!!freshIds?.has(album.id)}
            disabled={disabled}
            renaming={renamingId === album.id}
            onOpen={() => onOpen(album.id)}
            onStartRename={() => setRenamingId(album.id)}
            onEndRename={() => setRenamingId(current => (current === album.id ? null : current))}
            onRename={title => onRename(album.id, title)}
            onDelete={onDelete ? () => onDelete(album.id) : undefined}
          />
        ))}
        {onCreate && (
          <div className="album-folder new">
            <button type="button" className="fd" disabled={disabled || creating} onClick={() => void create()} aria-label={t('folders.newAlbum')}>
              <svg className="fd-back" viewBox="0 0 156 116" aria-hidden="true"><path d={NEW_BACK_PATH} /></svg>
              <span className="fd-plus"><Plus aria-hidden="true" className="size-3.5" /></span>
            </button>
            <span className="mt-2 truncate text-xs text-muted-foreground">{t('folders.newAlbum')}</span>
          </div>
        )}
      </div>
    </section>
  );
}

function AlbumFolder({ album, fresh, disabled, renaming, onOpen, onStartRename, onEndRename, onRename, onDelete }: {
  album: Book;
  fresh: boolean;
  disabled: boolean;
  renaming: boolean;
  onOpen: () => void;
  onStartRename: () => void;
  onEndRename: () => void;
  onRename: (title: string) => Promise<void>;
  onDelete?: () => void;
}) {
  const { t } = useTranslation('photos');
  const summary = usePhotoStore(s => s.summaries[album.id]);
  const covers = summary?.coverThumbs ?? [];
  // 点「改名」后等菜单收完再换输入框，焦点也别回到 ⋯ 按钮：否则刚出来的输入框会被抢走焦点、一失焦就提交了
  const renameRequested = useRef(false);
  // 菜单受控：行尾 ⋯ 与右键整张卡开的是同一个菜单
  const [menuOpen, setMenuOpen] = useState(false);
  const date = !summary
    ? ''
    : summary.count === 0
      ? t('folders.noPhotos')
      : formatDateRange([summary.from, summary.to]) ?? '';

  return (
    <div
      className={cn('album-folder group', fresh && 'fresh')}
      data-album-id={album.id}
      onContextMenu={event => {
        if (disabled || renaming) return;
        event.preventDefault();
        renameRequested.current = false;
        setMenuOpen(true);
      }}
    >
      <button type="button" className="fd" onClick={onOpen} aria-label={album.title}>
        <svg className="fd-back" viewBox="0 0 156 116" aria-hidden="true"><path d={BACK_PATH} /></svg>
        {[0, 1, 2].map(i => (
          <span key={i} className={`fd-p p${i + 1}`}>
            <span style={covers[i] ? { backgroundImage: `url("${photoUrl(covers[i])}")` } : undefined} />
          </span>
        ))}
        <span className="fd-front" />
      </button>
      {renaming ? <RenameInput title={album.title} onDone={onEndRename} onSubmit={onRename} /> : (
        <div className="mt-2 flex min-w-0 items-center gap-1">
          <span className="min-w-0 flex-1 truncate text-xs text-foreground" title={album.title}>{album.title}</span>
          <DropdownMenu
            open={menuOpen}
            onOpenChange={open => { if (open) renameRequested.current = false; setMenuOpen(open); }}
            onOpenChangeComplete={open => { if (!open && renameRequested.current) onStartRename(); }}
          >
            <DropdownMenuTrigger aria-label={t('folders.menu')} title={t('folders.menu')} disabled={disabled} className={MENU_TRIGGER}>
              <MoreHorizontal className="size-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-auto min-w-32"
              finalFocus={() => !renameRequested.current}
            >
              <DropdownMenuItem className={MENU_ITEM} onClick={() => { renameRequested.current = true; }}>
                <Pencil className="size-3" /><span className="flex-1">{t('folders.rename')}</span>
              </DropdownMenuItem>
              {onDelete && (
                <DropdownMenuItem className={MENU_ITEM} variant="destructive" onClick={onDelete}>
                  <Trash2 className="size-3" /><span className="flex-1">{t('folders.delete')}</span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      <span className="truncate text-[11px] text-muted-foreground">{date || ' '}</span>
    </div>
  );
}

function RenameInput({ title, onDone, onSubmit }: {
  title: string;
  onDone: () => void;
  onSubmit: (title: string) => Promise<void>;
}) {
  const { t } = useTranslation('photos');
  const ref = useRef<HTMLInputElement>(null);
  // Enter 提交后输入框卸载还会再触发一次失焦：只认第一次
  const settled = useRef(false);

  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  const finish = (commit: boolean) => {
    if (settled.current) return;
    settled.current = true;
    const next = ref.current?.value.trim() ?? '';
    onDone();
    if (commit && next && next !== title) void onSubmit(next).catch(err => console.warn('[AlbumFolders] rename', err));
  };

  return (
    <Input
      ref={ref}
      defaultValue={title}
      aria-label={t('folders.rename')}
      className="mt-1.5 h-6 px-1.5 text-xs"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') { event.preventDefault(); finish(true); }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
      }}
      onBlur={() => finish(true)}
    />
  );
}
