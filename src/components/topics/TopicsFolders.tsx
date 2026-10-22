/**
 * TopicsFolders — 主题首页的文件夹栅格（2026-10-22 起首页只留这一种布局、不再按状态分组）。
 *
 * 一个栅格列出当前状态筛选下的全部主题，卡片标题前带状态圈；入参 entries 已按搜索 / 状态筛选过滤、按偏好排好序。
 * 点文件夹打开主题，点标题原地改名（同时只改一个，由页面的 editingRel 决定）。
 * 多选：卡片左上角勾选框、修饰键点击、选择模式下普通点击都由卡片处理；Shift 区间按这里的渲染顺序。
 */
import { TopicFolderCard } from './TopicFolderCard';
import type { TopicEntry, TopicItemHandlers } from './topicsLayout';
import { useTranslation } from 'react-i18next';

const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-x-5 gap-y-[22px]';

export function TopicsFolders({ entries, searching, filtered, pinned, handlers }: {
  entries: TopicEntry[];
  searching: boolean;
  /** 正在按某个状态筛选（空态文案用） */
  filtered: boolean;
  pinned: Set<string>;
  handlers: TopicItemHandlers;
}) {
  const { t } = useTranslation('topics');
  const emptyText = searching ? t('assign.noMatch') : filtered ? t('emptyFiltered') : t('emptyAll');
  const order = entries.map(({ page }) => page.rel);
  return (
    <section aria-label={t('allTopics')} className={`${GRID} px-1.5 pt-1.5`}>
      {entries.length === 0
        ? <div className="col-span-full px-0.5 py-1 text-[11px] text-muted-foreground">{emptyText}</div>
        : entries.map(({ page, materials }) => (
          <TopicFolderCard
            key={page.rel}
            page={page}
            materials={materials}
            pinned={pinned.has(page.rel)}
            showStatus
            editing={handlers.editingRel === page.rel}
            selected={handlers.selected.has(page.rel)}
            selecting={handlers.selecting}
            onSelect={range => handlers.onSelect(page, { range }, order)}
            onOpen={() => handlers.onOpen(page)}
            onTogglePin={() => handlers.onTogglePin(page)}
            onSetStatus={next => handlers.onSetStatus(page, next)}
            onDelete={() => handlers.onDelete(page)}
            onStartRename={() => handlers.onStartRename(page)}
            validateRename={next => handlers.validateRename(page, next)}
            onCommitRename={next => handlers.onCommitRename(page, next)}
            onCancelRename={handlers.onCancelRename}
          />
        ))}
    </section>
  );
}
