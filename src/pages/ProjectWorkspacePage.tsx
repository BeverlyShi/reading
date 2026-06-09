/**
 * ProjectWorkspacePage — 项目「空白/全景工作区」（BEV-176 / B-2 · AC1「进空白工作区」）
 *
 * 空项目（自顶向下、暂无书）没有可读的书，故用本页承载：顶栏（返回 / 项目名 / ⋯解散）
 * + 真 ConversationCanvas（project 镜头全景）。空画布可手动「新建节点」先发散（接地流程归 G/BEV-163）。
 * 若项目已有来源书，提供「读这本」进真 ReaderPage。
 */

import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, MoreHorizontal, BookOpen } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConversationCanvas } from '@/components/ConversationCanvas';
import { DissolveProjectDialog } from '@/components/Workspace/DissolveProjectDialog';
import {
  getProject, dissolveProject, restoreProject,
  type ProjectSummary, type DissolveImpact,
} from '@/services/projectService';

export function ProjectWorkspacePage({
  projectId,
  onClose,
  onOpenBook,
}: {
  projectId: string;
  onClose: () => void;
  onOpenBook: (bookId: string, projectId: string) => void;
}) {
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [dissolveOpen, setDissolveOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    getProject(projectId).then(p => { if (alive) setProject(p); }).catch(() => {});
    return () => { alive = false; };
  }, [projectId]);

  const firstBook = project?.sourceBookIds[0] ?? null;

  const handleConfirmDissolve = useCallback(async (impact: DissolveImpact) => {
    setDissolveOpen(false);
    await dissolveProject(impact.projectId);
    toast(`已解散「${impact.name}」`, {
      duration: 3000,
      action: { label: '撤销', onClick: () => { void restoreProject(impact.projectId); } },
    });
    onClose();
  }, [onClose]);

  return (
    <div className="fixed inset-0 flex flex-col bg-background select-none">
      {/* 顶栏：返回 / 项目名（全景）/ 读这本 / ⋯解散 */}
      <div data-tauri-drag-region className="h-11 shrink-0 border-b border-border flex items-center gap-2 px-3">
        <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={onClose} aria-label="返回">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span className="text-sm font-bold truncate">{project?.name ?? '项目'}</span>
        <span className="text-[11px] text-muted-foreground shrink-0">· 全景</span>
        <div className="flex-1" />
        {firstBook && (
          <Button variant="outline" size="sm" className="h-7 gap-1" onClick={() => onOpenBook(firstBook, projectId)}>
            <BookOpen className="h-3.5 w-3.5" /> 读这本
          </Button>
        )}
        <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={() => setDissolveOpen(true)} aria-label="更多 · 解散">
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </div>

      {/* 项目全景画布（project 镜头）。空项目=空画布，可手动新建节点先发散。 */}
      <div className="flex-1 min-h-0">
        <ConversationCanvas scope={{ kind: 'project', id: projectId }} />
      </div>

      <DissolveProjectDialog
        projectId={projectId}
        open={dissolveOpen}
        onOpenChange={setDissolveOpen}
        onConfirm={handleConfirmDissolve}
      />
    </div>
  );
}
