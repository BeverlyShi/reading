/**
 * TopicPicker — 订阅源「放进哪个主题」的选择器（订阅页表格化方案 §7，照原型 Main.dc.html 的主题弹层）。
 *
 * 一个组件四处用：表格「所在主题」列的 chip、行 ⋯「移动到…」、工具条「管理这个订阅源」⋯「移动到…」、底部浮条「移动到…」；
 * 发现页的「+ 订阅」与浮条「订阅到…」也用它（那里没有当前主题，输入框下面多一行 hint 说明这是订到哪）。
 * 顶部输入框「搜索或新建主题…」（自动聚焦）→ 主题列表（全部主题 +「未分类」，当前主题打勾）→ 输入与任何主题都不同名
 * （trim、大小写不敏感）时末尾出「+ 新建主题「xxx」」。「未分类」是虚拟主题，输入它等于选它，不能新建同名。
 *
 * 点别的主题 = 立即移动；点当前主题 = 只关。回车：同名主题 → 选它；否则有筛选结果 → 第一个；都没有 → 新建。
 * ↑↓ 挪过高亮的，回车认高亮那项。Esc 关。
 *
 * 弹层用 Base UI Popover 直接拼：chip / 浮条按钮当触发器；行 ⋯ 菜单里点「移动到…」时没有自己的触发器，
 * 改用 anchor 贴着 ⋯ 那一格弹出。
 */
import { useMemo, useState, type ReactElement, type RefObject } from 'react';
import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { Plus } from 'lucide-react';
import { Command, CommandItem, CommandList } from '@/components/ui/command';
import { UNFILED_FOLDER_NAME } from '@/services/feed/feedTable';
import type { FeedFolder } from '@/services/feed/types';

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
    { value: UNFILED_VALUE, folderId: null, name: UNFILED_FOLDER_NAME },
  ];
  const list = needle ? all.filter(option => option.name.toLowerCase().includes(needle)) : all;
  const exact = needle ? all.find(option => option.name.trim().toLowerCase() === needle) : undefined;
  const canCreate = !!needle && !exact;
  const defaultValue = exact?.value ?? list[0]?.value ?? (canCreate ? CREATE_VALUE : '');
  return { q, list, canCreate, defaultValue };
}

function TopicPickerBody({ folders, current, hint, onPick, onCreate, onClose }: {
  folders: FeedFolder[];
  current: string | null | undefined;
  hint?: string;
  onPick: (folderId: string | null) => void;
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState('');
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
      label="移动到主题"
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
        placeholder="搜索或新建主题…"
        aria-label="搜索或新建主题"
        className="h-8 w-full bg-transparent px-2 text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
      />
      {hint && <p className="px-2 pb-1 text-[11.5px] text-muted-foreground">{hint}</p>}
      <div className="-mx-1 my-1 h-px bg-border" />
      <CommandList aria-label="主题" className="max-h-[min(280px,50vh)]">
        {list.map(option => (
          <CommandItem
            key={option.value}
            value={option.value}
            data-checked={option.folderId === current}
            onSelect={() => choose(option.value)}
            className="h-8 gap-2 rounded-md px-2 py-0 text-[13px] [&>svg:last-child]:text-primary"
          >
            <span className="min-w-0 flex-1 truncate" title={option.name}>{option.name}</span>
          </CommandItem>
        ))}
        {canCreate && (
          <CommandItem
            value={CREATE_VALUE}
            onSelect={() => choose(CREATE_VALUE)}
            className="h-8 gap-2 rounded-md px-2 py-0 text-[13px] text-primary data-[selected=true]:text-primary [&>svg:last-child]:hidden"
          >
            <Plus className="size-3.5 text-primary" />
            <span className="min-w-0 flex-1 truncate">新建主题「{q}」</span>
          </CommandItem>
        )}
      </CommandList>
    </Command>
  );
}

export function TopicPicker({
  folders, current, hint, open, onOpenChange, onPick, onCreate, trigger, anchor, side = 'bottom', align = 'start',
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
  /** 触发器（所在主题 chip / 浮条按钮）；不给就用 anchor 定位 */
  trigger?: ReactElement;
  anchor?: RefObject<Element | null>;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
}) {
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <PopoverPrimitive.Trigger render={trigger} />}
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          className="isolate z-50 outline-none"
          side={side}
          align={align}
          sideOffset={6}
          anchor={anchor}
        >
          <PopoverPrimitive.Popup
            aria-label="移动到主题"
            className="w-[220px] rounded-[10px] border border-border bg-popover p-1 text-popover-foreground shadow-[0_10px_30px_rgba(0,0,0,.12)] outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:animate-none"
          >
            <TopicPickerBody
              folders={folders}
              current={current}
              hint={hint}
              onPick={onPick}
              onCreate={onCreate}
              onClose={() => onOpenChange(false)}
            />
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
