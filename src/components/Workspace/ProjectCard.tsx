/**
 * ProjectCard — 学习项目列表卡（BEV-176 / B-2，真数据）
 * 研究型卡：N 来源 · M 节点 · K 归纳；空项目卡：X 已接地 · Y 未接地。
 * hover 右上「⋯」= 删除/解散入口之一（AC4 三入口之一）。
 */

import { MoreHorizontal } from 'lucide-react';
import type { ProjectSummary } from '@/services/projectService';

export function ProjectCard({
  project,
  onOpen,
  onDissolve,
}: {
  project: ProjectSummary;
  onOpen: () => void;
  onDissolve: () => void;
}) {
  const research = project.kind === 'research';
  const { stats } = project;

  // 副标题文案
  const meta = research
    ? `${stats.sourceCount} 个来源 · ${stats.nodeCount} 个节点${stats.synthCount ? ` · ${stats.synthCount} 个归纳` : ''}`
    : !(stats.grounded + stats.ungrounded)
      ? '空项目 · 先和 AI 发散，再导入内容接地'
      : stats.grounded
        ? `${stats.grounded} 个已接地 · ${stats.ungrounded} 个未接地`
        : `${stats.ungrounded} 个未接地节点 · 待导入内容接地`;

  return (
    <div className="group relative rounded-2xl border border-border bg-card p-4 transition-shadow hover:shadow-lg hover:-translate-y-0.5 duration-150">
      {/* hover「⋯」解散入口 */}
      <button
        onClick={e => { e.stopPropagation(); onDissolve(); }}
        aria-label="更多"
        className="absolute top-3 right-3 z-10 opacity-0 group-hover:opacity-100 transition-opacity rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>

      <button onClick={onOpen} className="block w-full text-left">
        <div className="flex items-center gap-2 mb-2.5 pr-6">
          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${research ? 'bg-emerald-500' : 'bg-amber-500'}`} />
          <span className="text-sm font-bold truncate">{project.name}</span>
          <span className="ml-auto text-[10px] font-semibold text-muted-foreground bg-muted px-2 py-0.5 rounded-full shrink-0">
            {research ? '研究型' : '自顶向下 · 空'}
          </span>
        </div>
        <div className="text-[11.5px] text-muted-foreground leading-relaxed min-h-[1.5em]">
          {meta}
        </div>
      </button>
    </div>
  );
}
