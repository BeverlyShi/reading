/**
 * ProjectsPage — 学习项目列表（B-1 mock）
 * 研究型卡 + 空项目卡 + 新建项目弹窗；点卡进入三栏工作区。
 * 另提供"预览独立书阅读态"入口，便于走查独立书态外壳（主题·书 / 加入项目）。
 */

import { useState } from 'react';
import { Plus, BookOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ProjectCard } from '@/components/Workspace/ProjectCard';
import { NewProjectDialog } from '@/components/Workspace/NewProjectDialog';
import { useProjectList, useWorkspaceMockStore } from '@/stores/workspaceMockStore';
import { MOCK_BOOKS } from '@/data/mockProjects';

export function ProjectsPage({ onOpenWorkspace }: { onOpenWorkspace: () => void }) {
  const { research, empty } = useProjectList();
  const enterProject = useWorkspaceMockStore(s => s.enterProject);
  const enterBlank = useWorkspaceMockStore(s => s.enterBlankProject);
  const createEmpty = useWorkspaceMockStore(s => s.createEmptyProject);
  const openIndependentBook = useWorkspaceMockStore(s => s.openIndependentBook);
  const [newOpen, setNewOpen] = useState(false);

  const total = research.length + empty.length;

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
                <ProjectCard key={p.id} project={p} onOpen={() => { enterProject(p.id); onOpenWorkspace(); }} />
              ))}
              {empty.map(p => (
                <ProjectCard key={p.id} project={p} onOpen={() => { enterBlank(p.id); onOpenWorkspace(); }} />
              ))}
            </div>
          )}

          {/* 走查辅助：预览独立书阅读态（外壳演示用，B-2 会由真实开书流程进入） */}
          <div className="mt-8 pt-5 border-t border-border/60">
            <div className="text-[11px] text-muted-foreground mb-2">外壳走查 · 预览独立书阅读态（演示）</div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => { openIndependentBook(MOCK_BOOKS[0].id); onOpenWorkspace(); }}
            >
              <BookOpen className="h-4 w-4 mr-1" /> 打开《{MOCK_BOOKS[0].title}》（独立书）
            </Button>
          </div>
        </div>
      </ScrollArea>

      <NewProjectDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        onCreate={name => { createEmpty(name); setNewOpen(false); onOpenWorkspace(); }}
      />
    </div>
  );
}
