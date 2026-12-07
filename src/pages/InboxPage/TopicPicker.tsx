/**
 * TopicPicker — 订阅源「放进哪个主题」的选择器（订阅页表格化方案 §7，照原型 Main.dc.html 的主题弹层）。
 *
 * 一个组件几处用：管理订阅表格「所在主题」列的 chip、行 ⋯「移动到…」、底部浮条「移动到…」；
 * 发现页的「+ 订阅」与浮条「订阅到…」也用它（那里没有当前主题，输入框下面多一行 hint 说明这是订到哪）。
 * 顶部输入框「搜索或新建主题…」（自动聚焦）→ 主题列表（全部主题 +「未分类」，当前主题打勾）→ 输入与任何主题都不同名
 * （trim、大小写不敏感）时末尾出「+ 新建主题「xxx」」。「未分类」是虚拟主题，输入它等于选它，不能新建同名。
 *
 * 点别的主题 = 立即移动；点当前主题 = 只关。回车：同名主题 → 选它；否则有筛选结果 → 第一个；都没有 → 新建。
 * ↑↓ 挪过高亮的，回车认高亮那项。Esc 关。
 *
 * 给了 onRename（管理订阅的所在主题 chip 与浮条「移动到…」）时，每个主题行悬停出铅笔 → 行内改名：回车 / 失焦保存、Esc 取消
 * （弹层不关）；「未分类」不能改；空名或没改动直接退出；与别的主题同名（trim、大小写不敏感）不保存，提示「已有同名主题」。
 * 改名是全局的（调用方走 renameFolder），不移动任何源。不给 onRename 的使用方（发现页、行 ⋯）没有铅笔。
 * 给了 onDelete 时铅笔旁边再出一个垃圾桶：删除这个分类（只拆分类，源回「未分类」，调用方带撤销）。「未分类」不能删。
 * 侧栏不再挂订阅分类，分类的改名 / 删除都在这里。
 *
 * 弹层用 Base UI Popover 直接拼：chip / 浮条按钮当触发器；行 ⋯ 菜单里点「移动到…」时没有自己的触发器，
 * 改用 anchor 贴着 ⋯ 那一格弹出。
 */
import { useMemo, useRef, useState, type ReactElement, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { Pencil, Plus, Trash2 } from '@/components/ui/icons';
import { Command, CommandItem, CommandList } from '@/components/ui/command';
import { cn } from '@/lib/utils';
import { unfiledFolderName } from '@/services/feed/feedTable';
import type { FeedFolder } from '@/services/feed/types';
import { YieldDragRegion } from '@/lib/dragRegionYield';

/** cmdk 的值得是字符串：「未分类」与「新建」各占一个不会撞上 uuid 的值。 */
const UNFILED_VALUE = '__unfiled__';
const CREATE_VALUE = '__create__';

export interface TopicOption {
  value: string;
  folderId: string | null;
  name: string;
}

/** 选择器里列什么、能不能新建、回车默认落在哪一项（纯函数，单测用）。 */
export function topicPickerModel(folders: FeedFolder[], query: string) {
  const q = query.trim();
  const needle = q.toLowerCase();
  const all: TopicOption[] = [
    ...folders.map(folder => ({ value: folder.id, folderId: folder.id as string | null, name: folder.name })),
    { value: UNFILED_VALUE, folderId: null, name: unfiledFolderName() },
  ];
  const list = needle ? all.filter(option => option.name.toLowerCase().includes(needle)) : all;
  const exact = needle ? all.find(option => option.name.trim().toLowerCase() === needle) : undefined;
  const canCreate = !!needle && !exact;
  const defaultValue = exact?.value ?? list[0]?.value ?? (canCreate ? CREATE_VALUE : '');
  return { q, list, canCreate, defaultValue };
}

/** 与别的主题（含「未分类」）重名：trim、大小写不敏感。 */
export function topicNameTaken(folders: FeedFolder[], folderId: string, name: string): boolean {
  const needle = name.trim().toLowerCase();
  return needle === unfiledFolderName().toLowerCase()
    || folders.some(folder => folder.id !== folderId && folder.name.trim().toLowerCase() === needle);
}

/** 行内改名框：回车 / 失焦保存，Esc 取消；按键不往外冒（不触发选择器的回车选中，也不关弹层）。 */
function RenameTopicInput({ folders, option, onRename, onDone }: {
  folders: FeedFolder[];
  option: TopicOption;
  onRename: (folderId: string, name: string) => Promise<void> | void;
  onDone: () => void;
}) {
  const { t } = useTranslation('feeds');
  const [draft, setDraft] = useState(option.name);
  const [taken, setTaken] = useState(false);
  const finished = useRef(false);
  const folderId = option.folderId!;

  const commit = () => {
    if (finished.current) return;
    const name = draft.trim();
    if (!name || name === option.name) { finished.current = true; onDone(); return; }
    if (topicNameTaken(folders, folderId, name)) { setTaken(true); return; }
    finished.current = true;
    void onRename(folderId, name);
    onDone();
  };

  return (
    <div className="px-0.5 py-px">
      <input
        autoFocus
        value={draft}
        onChange={event => { setDraft(event.target.value); setTaken(false); }}
        onFocus={event => event.currentTarget.select()}
        onBlur={commit}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') { event.preventDefault(); commit(); }
          if (event.key === 'Escape') { event.preventDefault(); finished.current = true; onDone(); }
        }}
        aria-label={t('picker.newName')}
        aria-invalid={taken || undefined}
        className="h-[30px] w-full rounded-md border border-primary bg-background px-2 text-xs text-foreground ring-3 ring-primary/15 outline-none"
      />
      {taken && <p role="alert" className="px-1 pt-1 pb-0.5 text-meta text-destructive">{t('picker.nameTaken')}</p>}
    </div>
  );
}

function TopicPickerBody({ folders, current, hint, onPick, onCreate, onRename, onDelete, onClose }: {
  folders: FeedFolder[];
  current: string | null | undefined;
  hint?: string;
  onPick: (folderId: string | null) => void;
  onCreate: (name: string) => void;
  onRename?: (folderId: string, name: string) => Promise<void> | void;
  onDelete?: (folderId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('feeds');
  const [query, setQuery] = useState('');
  const [active, setActive] = useState('');
  /** 正在改名的主题 */
  const [editing, setEditing] = useState<string | null>(null);
  const { q, list, canCreate, defaultValue } = useMemo(() => topicPickerModel(folders, query), [folders, query]);
  const values = [...list.map(option => option.value), ...(canCreate ? [CREATE_VALUE] : [])];
  const value = values.includes(active) ? active : defaultValue;

  const choose = (picked: string) => {
    if (picked === CREATE_VALUE) {
      if (!canCreate) return;
      onClose();
      onCreate(q);
      return;
    }
    const option = list.find(o => o.value === picked);
    if (!option) return;
    onClose();
    if (option.folderId !== current) onPick(option.folderId);
  };

  return (
    <Command
      label={t('picker.label')}
      shouldFilter={false}
      value={value}
      onValueChange={setActive}
      className="h-auto rounded-none! bg-transparent p-0"
    >
      <input
        autoFocus
        value={query}
        onChange={event => { setQuery(event.target.value); setActive(''); }}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (value) choose(value);
        }}
        placeholder={t('picker.searchPlaceholder')}
        aria-label={t('picker.searchAria')}
        className="h-7 w-full bg-transparent px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground"
      />
      {hint && <p className="px-2 pb-1 text-meta text-muted-foreground">{hint}</p>}
      <div className="-mx-1 my-1 h-px bg-border" />
      <CommandList aria-label={t('filter.folder')} className="max-h-[min(280px,50vh)]">
        {list.map(option => {
          const renamable = !!onRename && option.folderId !== null;
          const deletable = !!onDelete && option.folderId !== null;
          if (renamable && editing === option.folderId) {
            return (
              <RenameTopicInput
                key={option.value}
                folders={folders}
                option={option}
                onRename={onRename}
                onDone={() => setEditing(null)}
              />
            );
          }
          return (
            <div key={option.value} className="group/topic relative">
              <CommandItem
                value={option.value}
                data-checked={option.folderId === current}
                onSelect={() => choose(option.value)}
                className={cn('h-7 gap-2 rounded-md px-2 py-0 text-xs [&>svg:last-child]:text-primary', renamable && 'pr-9', renamable && deletable && 'pr-16')}
              >
                <span className="min-w-0 flex-1 truncate" title={option.name}>{option.name}</span>
              </CommandItem>
              {renamable && (
                <button
                  type="button"
                  title={t('picker.rename')}
                  aria-label={t('picker.renameAria', { name: option.name })}
                  onClick={() => setEditing(option.folderId)}
                  className={cn(
                    'absolute top-[3px] flex size-[26px] items-center justify-center rounded-md text-muted-foreground opacity-0 outline-hidden transition-opacity group-hover/topic:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:opacity-100',
                    deletable ? 'right-8' : 'right-1',
                  )}
                >
                  <Pencil className="size-3" />
                </button>
              )}
              {deletable && (
                <button
                  type="button"
                  title={t('picker.delete')}
                  aria-label={t('picker.deleteAria', { name: option.name })}
                  onClick={() => onDelete!(option.folderId!)}
                  className="absolute top-[3px] right-1 flex size-[26px] items-center justify-center rounded-md text-muted-foreground opacity-0 outline-hidden transition-opacity group-hover/topic:opacity-100 hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:opacity-100"
                >
                  <Trash2 className="size-3" />
                </button>
              )}
            </div>
          );
        })}
        {canCreate && (
          <CommandItem
            value={CREATE_VALUE}
            onSelect={() => choose(CREATE_VALUE)}
            className="h-7 gap-2 rounded-md px-2 py-0 text-xs text-primary data-[selected=true]:text-primary [&>svg:last-child]:hidden"
          >
            <Plus className="size-3 text-primary" />
            <span className="min-w-0 flex-1 truncate">{t('picker.create', { name: q })}</span>
          </CommandItem>
        )}
      </CommandList>
    </Command>
  );
}

export function TopicPicker({
  folders, current, hint, open, onOpenChange, onPick, onCreate, onRename, onDelete, trigger, anchor, side = 'bottom', align = 'start',
}: {
  folders: FeedFolder[];
  /** 当前所在主题（null = 未分类）；undefined = 选中的几个源不在同一个主题，谁都不打勾 */
  current: string | null | undefined;
  /** 输入框下面一行小灰字（发现页「订阅到哪个主题」）；不给就没有 */
  hint?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 选了另一个主题（选当前主题只关不调） */
  onPick: (folderId: string | null) => void;
  /** 新建这个名字的主题并移进去（名字已 trim） */
  onCreate: (name: string) => void;
  /** 给主题改名（名字已 trim、确认不重名）；不给就没有铅笔 */
  onRename?: (folderId: string, name: string) => Promise<void> | void;
  /** 删除分类（源回「未分类」）；不给就没有垃圾桶 */
  onDelete?: (folderId: string) => void;
  /** 触发器（所在主题 chip / 浮条按钮）；不给就用 anchor 定位 */
  trigger?: ReactElement;
  anchor?: RefObject<Element | null>;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
}) {
  const { t } = useTranslation('feeds');
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <PopoverPrimitive.Trigger render={trigger} />}
      <PopoverPrimitive.Portal>
        <YieldDragRegion />
        <PopoverPrimitive.Positioner
          className="isolate z-50 outline-none"
          side={side}
          align={align}
          sideOffset={6}
          anchor={anchor}
        >
          <PopoverPrimitive.Popup
            data-slot="popover-content"
            aria-label={t('picker.label')}
            className="w-[220px] rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-float outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:animate-none"
          >
            <TopicPickerBody
              folders={folders}
              current={current}
              hint={hint}
              onPick={onPick}
              onCreate={onCreate}
              onRename={onRename}
              onDelete={onDelete}
              onClose={() => onOpenChange(false)}
            />
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
