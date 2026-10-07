/**
 * workspaceTree — 主题工作区左栏与整屏阅读左栏共用的树零件（照原型 views.css 的 `.ws-tree .grp .node .share-n`）。
 *
 * 节点最小高 32、圆角 8，悬停 4.5% 黑底，选中白底带一层轻投影；组标题 12px / 600。
 */

import type { HTMLAttributes, ReactNode } from 'react';
import { File, Plus, Users } from 'lucide-react';
import { cn } from '@/lib/utils';

/** .node */
export const TREE_NODE = 'flex min-h-7 w-full items-center gap-1.5 rounded-md py-1 pr-1 pl-1.5 text-left text-xs';
export const TREE_NODE_HOVER = 'cursor-pointer hover:bg-black/[0.045]';
export const TREE_NODE_ACTIVE = 'bg-background shadow-[0_1px_2px_rgba(0,0,0,.07)] hover:bg-background';
/** 行尾 / 组标题上的小图标按钮（20px；组标题上加 size-6） */
export const TREE_ACTION = 'flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-black/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

/** .ws-tree .node：前面留一格与带箭头的节点对齐 */
export function TreeNode({ active, disabled, add, icon, label, title, ariaLabel, tail, onClick, className, treeRel }: {
  active?: boolean;
  disabled?: boolean;
  /** .node.add：灰字，悬停变品牌色 */
  add?: boolean;
  icon: ReactNode;
  label: string;
  title?: string;
  ariaLabel?: string;
  tail?: ReactNode;
  onClick?: () => void;
  className?: string;
  /** 这一行对应的 wiki 页面：新建后靠 `data-tree-rel` 找到这一行高亮 */
  treeRel?: string;
}) {
  return (
    <button
      data-tree-rel={treeRel}
      type="button"
      disabled={disabled}
      aria-current={active ? 'page' : undefined}
      aria-label={ariaLabel}
      title={title ?? label}
      onClick={onClick}
      className={cn(
        TREE_NODE,
        disabled ? 'cursor-default text-muted-foreground' : TREE_NODE_HOVER,
        add && 'text-muted-foreground hover:text-primary',
        active && TREE_NODE_ACTIVE,
        className,
      )}
    >
      <span aria-hidden="true" className="w-3.5 shrink-0" />
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {tail}
    </button>
  );
}

/** .grp：组标题（图标 + 名称 + 计数 + 动作） */
export function TreeGroup({ icon, label, badge, action, className, ...rest }: {
  icon?: ReactNode;
  label: string;
  badge?: number;
  action?: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, 'children'>) {
  return (
    <div {...rest} className={cn('mt-1.5 flex h-[30px] items-center gap-1.5 rounded-md px-1.5 text-[11px] text-foreground/70', className)}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge !== undefined && <TreeBadge count={badge} />}
      {action}
    </div>
  );
}

/** .badge */
export function TreeBadge({ count, className }: { count: number; className?: string }) {
  return (
    <span className={cn('inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md bg-muted px-1.5 text-[11px] font-normal text-muted-foreground tabular-nums', className)}>
      {count}
    </span>
  );
}

/** .share-n：被多个主题使用时的人数；1 个及以下不显示 */
export function ShareCount({ count, title }: { count: number; title?: string }) {
  if (count <= 1) return null;
  return (
    // design-token-exception: 角标，main 原 10px
    <span title={title ?? `${count} 个主题在用这页`} className="inline-flex shrink-0 items-center gap-[3px] pr-0.5 text-[10px] text-muted-foreground tabular-nums">
      <Users aria-hidden="true" className="size-2.5" />{count}
    </span>
  );
}

/**
 * .node.pend：没有内容总结时那一行可点，直接写一篇（照原型 create.js 的 `P.pendSummary`）。
 * 灰字，行尾「＋ 写一篇」；悬停整行时行尾变品牌色、标题加深一档。工作区资料树与整屏阅读左栏共用
 */
export function PendingSummaryNode({ iconClassName, onClick }: { iconClassName: string; onClick: () => void }) {
  return (
    <TreeNode
      icon={<File aria-hidden="true" className={cn('shrink-0', iconClassName)} />}
      label="内容总结 · 未收录"
      title="写一篇内容总结，名字默认用资料标题"
      className="group/pend text-muted-foreground hover:text-foreground/75"
      tail={(
        <span className="inline-flex shrink-0 items-center gap-[3px] pr-1 text-[11px] text-muted-foreground group-hover/pend:text-primary">
          <Plus aria-hidden="true" className="size-3" />写一篇
        </span>
      )}
      onClick={onClick}
    />
  );
}

/** 树里对应这一页的那一行（`data-tree-rel`）；scope 限定在某份资料或某个侧栏里找 */
export function treeRowOf(rel: string, scope: ParentNode = document): HTMLElement | undefined {
  return [...scope.querySelectorAll<HTMLElement>('[data-tree-rel]')].find(el => el.dataset.treeRel === rel);
}
