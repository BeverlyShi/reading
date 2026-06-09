/**
 * ProjectCard — 项目列表卡（B-1）：研究型卡 / 空项目卡
 */

import { mockBook, type MockProject } from '@/data/mockProjects';

export function ProjectCard({ project, onOpen }: { project: MockProject; onOpen: () => void }) {
  if (project.kind === 'research') {
    const sources = project.sourceBookIds.length;
    const nodes = sources * 4; // mock 统计
    const synth = sources > 1 ? 2 : 0;
    const seed = mockBook(project.sourceBookIds[0]);
    return (
      <button
        onClick={onOpen}
        className="text-left rounded-2xl border border-border bg-card p-4 transition-shadow hover:shadow-lg hover:-translate-y-0.5 duration-150"
      >
        <div className="flex items-center gap-2 mb-2.5">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
          <span className="text-sm font-bold truncate">{project.name}</span>
          <span className="ml-auto text-[10px] font-semibold text-muted-foreground bg-muted px-2 py-0.5 rounded-full shrink-0">
            展开自《{seed?.short.replace('\n', '') ?? '书'}》
          </span>
        </div>
        <div className="text-[11.5px] text-muted-foreground leading-relaxed">
          {sources} 个来源 · {nodes} 个节点{synth ? ` · ${synth} 个归纳` : ''}
          <br />最近研究：屏幕 → 节律 → 注意力 因果链
        </div>
        <div className="mt-3 h-[54px] rounded-lg bg-violet-50 overflow-hidden">
          <svg viewBox="0 0 250 54" className="w-full h-full">
            <line x1="50" y1="20" x2="120" y2="34" stroke="#a5b4fc" strokeWidth="1.5" />
            <line x1="120" y1="34" x2="190" y2="18" stroke="#c9bdf7" strokeWidth="1.5" strokeDasharray="4 3" />
            <circle cx="50" cy="20" r="6" fill="#5b6ef0" />
            <circle cx="120" cy="34" r="6" fill="#7c5cf0" />
            <circle cx="190" cy="18" r="6" fill="#0e9f6e" />
          </svg>
        </div>
      </button>
    );
  }

  // 空项目卡
  const g = project.grounded ?? 0;
  const u = project.ungrounded ?? 0;
  const cnt = g + u;
  const meta = !cnt
    ? '空项目 · 先和 AI 发散，再导入内容接地'
    : g
      ? `${g} 个已接地 · ${u} 个未接地`
      : `${u} 个未接地节点 · 待导入内容接地`;
  return (
    <button
      onClick={onOpen}
      className="text-left rounded-2xl border border-border bg-card p-4 transition-shadow hover:shadow-lg hover:-translate-y-0.5 duration-150"
    >
      <div className="flex items-center gap-2 mb-2.5">
        <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
        <span className="text-sm font-bold truncate">{project.name}</span>
        <span className="ml-auto text-[10px] font-semibold text-muted-foreground bg-muted px-2 py-0.5 rounded-full shrink-0">
          自顶向下 · 空
        </span>
      </div>
      <div className="text-[11.5px] text-muted-foreground leading-relaxed">{meta}</div>
      <div className="mt-3 h-[54px] rounded-lg bg-amber-50 overflow-hidden">
        <svg viewBox="0 0 250 54" className="w-full h-full">
          <circle cx="90" cy="27" r="7" fill="none" stroke="#d97706" strokeWidth="1.5" strokeDasharray="3 3" />
          <circle cx="165" cy="27" r="7" fill="none" stroke="#e7c98a" strokeWidth="1.5" strokeDasharray="3 3" />
        </svg>
      </div>
    </button>
  );
}
