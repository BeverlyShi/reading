/**
 * ProjectsPage — 学习项目列表（BEV-176 / B-2，真数据）
 * 研究型卡 + 空项目卡（读 projectService 真统计）+ 新建项目弹窗 + 解散闭环（影响预览 + 3 秒撤销）。
 * 点研究型项目 → 打开其首本来源书（复用真 ReaderPage）。
 */

import { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ProjectCard } from '@/components/Workspace/ProjectCard';
import { NewProjectDialog } from '@/components/Workspace/NewProjectDialog';
import { DissolveProjectDialog } from '@/components/Workspace/DissolveProjectDialog';
import {
  listProjects, createEmptyProject, dissolveProject, restoreProject,
  type ProjectSummary, type DissolveImpact,
} from '@/services/projectService';

export function ProjectsPage({ onOpenBook, onOpenProjectWorkspace }: {
  onOpenBook: (bookId: string, projectId?: string) => void;
  onOpenProjectWorkspace: (projectId: string) => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [newOpen, setNewOpen] = useState(false);
  const [dissolveId, setDissolveId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setProjects(await listProjects());
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const research = projects.filter(p => p.kind === 'research');
  const empty = projects.filter(p => p.kind === 'empty');
  const total = projects.length;

  const openProject = (p: ProjectSummary) => {
    if (p.sourceBookIds.length > 0) {
      onOpenBook(p.sourceBookIds[0], p.id);
    } else {
      // 空项目（无书）→ 进项目全景空白工作区（先发散）
      onOpenProjectWorkspace(p.id);
    }
  };

  const handleCreate = async (name: string) => {
    const id = await createEmptyProject(name);
    setNewOpen(false);
    await refresh();
    toast.success(`已创建项目「${name.trim() || '未命名研究'}」`);
    onOpenProjectWorkspace(id); // AC1：新建 → 落库 → 进空白工作区
  };

  // 确认解散 → 真删 + 收尾（列表移除研究产出后刷新）+ 3 秒撤销
  const handleConfirmDissolve = useCallback(async (impact: DissolveImpact) => {
    setDissolveId(null);
    await dissolveProject(impact.projectId);
    await refresh();
    toast(`已解散「${impact.name}」`, {
      duration: 3000,
      action: {
        label: '撤销',
        onClick: async () => { await restoreProject(impact.projectId); await refresh(); },
      },
    });
  }, [refresh]);

  return (
    <div className="h-full flex flex-col">
      {/* topbar */}
      <div data-tauri-drag-region className="px-6 py-3 flex items-center gap-3 shrink-0">
        <h1 className="text-base font-bold">学习项目</h1>
        <span className="text-xs text-muted-foreground">· {total} 个</span>
        <div className="flex-1" />
        <Button size="sm" onClick={() => setNewOpen(true)}>
          <Plus className="h-4 w-4 mr-1" /> 新建项目
        </Button>
      </div>

      <ScrollArea className="flex-1">
        <div className="px-6 pb-10">
          <p className="text-[12px] text-muted-foreground mb-4">
            只放真正被「升级成研究」的项目。点项目进入<b className="text-foreground">同一套三栏工作区</b>（范围 = 项目）。
          </p>

          {total === 0 ? (
            <div className="text-[13px] text-muted-foreground bg-muted/40 border border-dashed border-border rounded-xl p-6 max-w-xl">
              还没有项目。去内容库点开一本书读，读到想深挖时点「<b className="text-foreground">加入项目</b>」；
              或点右上「<b className="text-foreground">新建项目</b>」自顶向下建一个空项目，先和 AI 发散。
            </div>
          ) : (
            <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
              {research.map(p => (
                <ProjectCard key={p.id} project={p} onOpen={() => openProject(p)} onDissolve={() => setDissolveId(p.id)} />
              ))}
              {empty.map(p => (
                <ProjectCard key={p.id} project={p} onOpen={() => openProject(p)} onDissolve={() => setDissolveId(p.id)} />
              ))}
            </div>
          )}
        </div>
      </ScrollArea>

      <NewProjectDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        onCreate={handleCreate}
      />

      <DissolveProjectDialog
        projectId={dissolveId}
        open={dissolveId !== null}
        onOpenChange={o => { if (!o) setDissolveId(null); }}
        onConfirm={handleConfirmDissolve}
      />
    </div>
  );
}
