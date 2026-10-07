/**
 * TopicsBoard — 主题首页的看板布局（照原型 .design/topic-status-groups/PlanC 的 `isBoard` 分支）。
 *
 * 固定按状态分三列，按研究进度从左到右：待研究 → 研究中 → 阶段完成（与首页分组顺序不同）。看板占满剩余高度，列内各自滚动。
 * 展开的列：列头整块是收起按钮（箭头 + 状态圈 + 状态名），悬停出「+」在该状态新建；收起的列是 52px 竖条，点开即展开。
 * 收起记录与文件夹 / 列表共用（groups.collapsed），搜索时一律展开。列内顺序由排序偏好决定，不支持手动排。不报数。
 *
 * 拖卡片到另一列（含收起的竖条）= 改状态，走页面的 handleSetStatus（带撤销 toast）；只有目标状态与卡片当前状态不同才亮、才生效。
 * 拖拽发起元素是 div（macOS WebKit 下 button 拖不起来），dataTransfer 沿用 TOPIC_DRAG_TYPE，所以看板卡也能拖进侧栏固定。
 * 键盘可达路径是卡片右上角「⋯」里的状态单选。
 *
 * 卡片：点标题 = 原地改名（InlineTopicTitle），点卡片其余地方 = 打开主题；底行左侧悬停出「打开 ↗」，是键盘可达的打开入口。
 * 改名中卡片不可拖、点卡片也不打开。
 */
import { useRef, useState, type DragEvent } from 'react';
import { ChevronDown, ChevronRight, MoreHorizontal, Pin, Plus } from 'lucide-react';
import { TOPIC_DRAG_TYPE } from '@/lib/dragTypes';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { Book } from '@/types/book';
import { formatRelativeEdited } from '@/services/topics/topicStats';
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { InlineTopicTitle, OpenTopicButton } from './InlineTopicTitle';
import { TopicMenuContent } from './TopicActionsMenu';
import { FormatTile, StatusRing } from './topicVisuals';
import { isGroupFolded, type TopicEntry, type TopicGroupControls, type TopicItemHandlers } from './topicsLayout';
import './topicHome.css';

/** 看板的列顺序：按研究进度 待研究 → 研究中 → 阶段完成 */
export const BOARD_STATUS_ORDER: QuestionStatus[] = ['未解答', '部分回答', '已回答'];

/** 放置高亮：内描边 2px 品牌色 + 品牌色浅底 */
const DROP_OVER = 'bg-primary/5 shadow-[inset_0_0_0_2px_var(--primary)]';

export function TopicsBoard({ entries, searching, pinned, handlers, groups }: {
  entries: TopicEntry[];
  searching: boolean;
  pinned: Set<string>;
  handlers: TopicItemHandlers;
  groups: TopicGroupControls;
}) {
  const [draggingRel, setDraggingRel] = useState<string | null>(null);
  const [overStatus, setOverStatus] = useState<QuestionStatus | null>(null);

  const dragging = draggingRel ? entries.find(({ page }) => page.rel === draggingRel)?.page ?? null : null;
  const canDropOn = (status: QuestionStatus) => !!dragging && (dragging.status ?? '未解答') !== status;

  const endDrag = () => {
    setDraggingRel(null);
    setOverStatus(null);
  };

  const dropTarget = (status: QuestionStatus) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!canDropOn(status)) return;
      event.preventDefault();
      try { event.dataTransfer.dropEffect = 'move'; } catch { /* 部分环境只读 */ }
      if (overStatus !== status) setOverStatus(status);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      // 进到列里的子元素也会触发 dragleave，指针还在列内就不算离开
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) return;
      setOverStatus(current => (current === status ? null : current));
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      const page = dragging;
      endDrag();
      if (page && (page.status ?? '未解答') !== status) handlers.onSetStatus(page, status);
    },
  });

  return (
    <div role="group" aria-label="主题看板" className="flex min-h-0 flex-1 items-stretch gap-3.5 pt-1">
      {BOARD_STATUS_ORDER.map(status => {
        const label = STATUS_LABEL[status];
        const folded = isGroupFolded(groups.collapsed, status, searching);
        const over = overStatus === status && canDropOn(status);

        if (folded) {
          return (
            <button
              key={status}
              type="button"
              data-board-column={status}
              data-topic-section={status}
              aria-expanded={false}
              aria-label={`展开「${label}」`}
              title={`展开「${label}」`}
              onClick={() => groups.onToggleGroup(status)}
              {...dropTarget(status)}
              className={cn(
                'flex w-[52px] shrink-0 flex-col items-center gap-3 rounded-[14px] bg-muted py-4 outline-hidden transition-[background-color,box-shadow] hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring',
                over && DROP_OVER,
              )}
            >
              <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <StatusRing status={status} />
              <span className="text-[15px] font-semibold tracking-[3px] [writing-mode:vertical-rl]">{label}</span>
            </button>
          );
        }

        const list = entries.filter(({ page }) => (page.status ?? '未解答') === status);
        return (
          <section
            key={status}
            aria-label={label}
            data-board-column={status}
            data-topic-section={status}
            {...dropTarget(status)}
            className={cn(
              'flex min-w-0 flex-[1_1_0] flex-col rounded-[14px] bg-muted px-2 pt-1.5 pb-2 transition-[background-color,box-shadow]',
              over && DROP_OVER,
            )}
          >
            <div className="group/band flex h-11 shrink-0 items-center gap-1">
              <button
                type="button"
                aria-expanded
                onClick={() => groups.onToggleGroup(status)}
                className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 text-left outline-hidden hover:bg-black/4 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                <StatusRing status={status} />
                <span className="truncate text-[15px] font-semibold">{label}</span>
              </button>
              <button
                type="button"
                aria-label={`在「${label}」新建`}
                title={`在「${label}」新建`}
                onClick={() => groups.onCreate(status)}
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity outline-hidden group-hover/band:opacity-100 hover:bg-black/5 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Plus className="size-[15px]" />
              </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-0.5 pt-1 pb-0.5">
              {list.length === 0 ? (
                <div className="flex h-[72px] shrink-0 items-center justify-center rounded-[10px] border-[1.5px] border-dashed border-border text-[13px] text-muted-foreground">
                  拖到这里
                </div>
              ) : list.map(({ page, materials }) => (
                <BoardCard
                  key={page.rel}
                  rel={page.rel}
                  title={page.title}
                  editing={handlers.editingRel === page.rel}
                  status={page.status ?? '未解答'}
                  mtimeMs={page.mtimeMs}
                  materials={materials}
                  pinned={pinned.has(page.rel)}
                  dragging={draggingRel === page.rel}
                  onDragStart={() => setDraggingRel(page.rel)}
                  onDragEnd={endDrag}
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
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** 卡片底行的类型色块：按格式去重，最多 3 个 */
function distinctFormats(materials: Book[]): Book['format'][] {
  return [...new Set(materials.map(book => book.format))].slice(0, 3);
}

function BoardCard({
  rel, title, status, mtimeMs, materials, pinned, dragging, editing,
  onDragStart, onDragEnd, onOpen, onTogglePin, onSetStatus, onDelete,
  onStartRename, validateRename, onCommitRename, onCancelRename,
}: {
  rel: string;
  title: string;
  status: QuestionStatus;
  mtimeMs: number | null;
  materials: Book[];
  pinned: boolean;
  dragging: boolean;
  /** 标题正在原地改名 */
  editing: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onOpen: () => void;
  onTogglePin: () => void;
  onSetStatus: (status: QuestionStatus) => void;
  onDelete: () => void;
  onStartRename: () => void;
  validateRename: (title: string) => string | null;
  onCommitRename: (title: string) => Promise<string | null>;
  onCancelRename: () => void;
}) {
  const formats = distinctFormats(materials);
  const edited = formatRelativeEdited(mtimeMs);
  // 按下时还在改名：这次点击只是让输入框失焦收尾，不算打开
  const editingAtPress = useRef(false);
  return (
    <div
      data-topic-card={rel}
      draggable={!editing}
      onDragStart={event => {
        onDragStart();
        try {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData(TOPIC_DRAG_TYPE, rel);
        } catch {
          // 部分环境不给写 dataTransfer：列间拖动靠组件 state，不受影响
        }
      }}
      onDragEnd={onDragEnd}
      onMouseDownCapture={() => { editingAtPress.current = editing; }}
      onClick={event => {
        // 菜单是传送门渲染的，React 事件照样冒泡上来：只认卡片内 DOM 上的点击
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (editing || editingAtPress.current) return;
        onOpen();
      }}
      className={cn(
        'group/card relative flex shrink-0 flex-col gap-2.5 rounded-[10px] border border-border/70 bg-background px-3.5 py-3 shadow-[0_1px_2px_rgba(0,0,0,.04)] transition-[border-color,box-shadow,opacity] hover:border-border hover:shadow-[0_3px_10px_rgba(0,0,0,.06)]',
        editing ? 'cursor-default' : 'cursor-grab',
        dragging && 'opacity-35',
      )}
    >
      <div className="flex items-start gap-1.5 pr-6 text-[14px] leading-normal font-semibold">
        {pinned && (
          <span role="img" aria-label="已固定到侧栏" title="已固定到侧栏" className="mt-[5px] inline-flex shrink-0 text-muted-foreground">
            <Pin className="size-[12px]" />
          </span>
        )}
        <InlineTopicTitle
          title={title}
          editing={editing}
          onStartEdit={onStartRename}
          validate={validateRename}
          onCommit={onCommitRename}
          onCancel={onCancelRename}
          className="line-clamp-2"
          editClassName="flex-1"
          inputClassName="h-[26px]"
        />
      </div>
      <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
        <OpenTopicButton title={title} onOpen={onOpen} className={cn('group-hover/card:opacity-100', editing && 'invisible')} />
        {formats.map(format => <FormatTile key={format} format={format} size="sm" />)}
        <span className="flex-1" />
        {edited && <span>{edited}</span>}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`主题操作：${title}`}
          title="更多"
          onClick={event => event.stopPropagation()}
          className="absolute top-2 right-2 flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-hidden group-hover/card:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:opacity-100"
        >
          <MoreHorizontal className="size-[15px]" />
        </DropdownMenuTrigger>
        <TopicMenuContent
          pinned={pinned}
          status={status}
          renameInline
          onTogglePin={onTogglePin}
          onSetStatus={onSetStatus}
          onRename={onStartRename}
          onDelete={onDelete}
        />
      </DropdownMenu>
    </div>
  );
}
