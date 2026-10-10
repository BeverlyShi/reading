/**
 * TopicsFolders — 主题首页的文件夹布局。
 *
 * 按状态分组：研究中 → 待研究 → 阶段完成，每组一条 TopicStatusBand（吸顶、可收起），展开时下面是文件夹卡栅格；
 * 不分组：一个栅格列全部主题，卡片标题前带状态圈。入参 entries 已按搜索过滤、按偏好排好序。
 * 点文件夹打开主题，点标题原地改名（同时只改一个，由页面的 editingRel 决定）。
 * 多选：卡片左上角勾选框、修饰键点击、选择模式下普通点击都由卡片处理；Shift 区间按这里的渲染顺序（不含收起的组）。
 * 展开且非空的分组条带组勾选框，选上 / 取消本组全部。
 */
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { TopicFolderCard } from './TopicFolderCard';
import { TopicStatusBand } from './TopicStatusBand';
import { HOME_STATUS_ORDER } from './topicVisuals';
import { groupCheckState, isGroupFolded, type TopicEntry, type TopicGroupControls, type TopicItemHandlers } from './topicsLayout';
import { useTranslation } from 'react-i18next';

const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-x-5 gap-y-[22px]';

export function TopicsFolders({ entries, grouped, searching, pinned, handlers, groups }: {
  entries: TopicEntry[];
  grouped: boolean;
  searching: boolean;
  pinned: Set<string>;
  handlers: TopicItemHandlers;
  groups: TopicGroupControls;
}) {
  const { t } = useTranslation('topics');
  const emptyText = searching ? t('assign.noMatch') : t('emptyGroup');
  const listOf = (status: QuestionStatus) => entries.filter(({ page }) => page.status === status);
  // Shift 区间的顺序：页面上实际渲染出来的卡片，收起的组不算
  const order = (grouped
    ? HOME_STATUS_ORDER.flatMap(status => (isGroupFolded(groups.collapsed, status, searching) ? [] : listOf(status)))
    : entries
  ).map(({ page }) => page.rel);
  const renderCard = ({ page, materials }: TopicEntry, showStatus: boolean) => (
    <TopicFolderCard
      key={page.rel}
      page={page}
      materials={materials}
      pinned={pinned.has(page.rel)}
      showStatus={showStatus}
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
  );
  const empty = <div className="px-0.5 py-1 text-[11px] text-muted-foreground">{emptyText}</div>;

  if (!grouped) {
    return (
      <section aria-label={t('allTopics')} className={`${GRID} pt-4`}>
        {entries.length === 0 ? empty : entries.map(entry => renderCard(entry, true))}
      </section>
    );
  }

  return (
    <>
      {HOME_STATUS_ORDER.map(status => {
        const list = listOf(status);
        const folded = isGroupFolded(groups.collapsed, status, searching);
        const rels = list.map(({ page }) => page.rel);
        const checked = groupCheckState(rels, handlers.selected);
        return (
          <section key={status} data-topic-section={status} aria-label={STATUS_LABEL[status]} className="mb-1.5">
            <TopicStatusBand
              status={status}
              open={!folded}
              onToggle={() => groups.onToggleGroup(status)}
              onCreate={() => groups.onCreate(status)}
              selection={folded || rels.length === 0 ? undefined : {
                checked,
                shown: handlers.selecting,
                onToggle: () => handlers.onSelectMany(rels, checked !== true),
              }}
            />
            {!folded && (
              <div className={`${GRID} px-1.5 pt-4 pb-5`}>
                {list.length === 0 ? empty : list.map(entry => renderCard(entry, false))}
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}
