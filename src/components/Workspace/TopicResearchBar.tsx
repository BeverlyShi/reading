/**
 * TopicResearchBar — 内容库「主题 → 研究」最小入口（BEV-176 / B-2 · D5）
 *
 * 按主题聚合内容库的书；每个有书的主题给一张小卡：
 *   · 未升级 → 「展开研究」(promoteTopicToProject → 进项目读首本书)
 *   · 已升级 → 「进入研究」+ hover「⋯」解散（AC4 三入口之三，复用 DissolveProjectDialog）
 * 一主题一项目由 projectService 保证；解散后该主题卡退回「展开研究」。
 */

import { useCallback, useEffect, useState } from 'react';
import { MoreHorizontal, Sparkles, FolderKanban } from 'lucide-react';
import { toast } from 'sonner';
import { useBookStore } from '@/stores/bookStore';
import { getAllTopics } from '@/services/bookService';
import {
  listProjects, promoteTopicToProject, dissolveProject, restoreProject,
  type ProjectSummary, type DissolveImpact,
} from '@/services/projectService';
import type { Topic } from '@/types/book';
import { DissolveProjectDialog } from './DissolveProjectDialog';

export function TopicResearchBar({ onOpenBook }: { onOpenBook: (bookId: string, projectId: string) => void }) {
  const books = useBookStore(s => s.books);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [dissolveId, setDissolveId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [t, p] = await Promise.all([getAllTopics(), listProjects()]);
    setTopics(t);
    setProjects(p);
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  // 仅展示有书的主题
  const rows = topics
    .map(t => {
      const topicBooks = books.filter(b => b.topicId === t.id);
      const project = projects.find(p => p.kind === 'research' && p.sourceTopicId === t.id) ?? null;
      return { topic: t, bookCount: topicBooks.length, firstBookId: topicBooks[0]?.id ?? null, project };
    })
    .filter(r => r.bookCount > 0);

  if (rows.length === 0) return null;

  const expand = async (topicId: string, firstBookId: string | null) => {
    const r = await promoteTopicToProject(topicId);
    if (r.created) toast.success(`已升级为研究项目「${r.name}」`);
    await refresh();
    const target = firstBookId ?? (await listProjects()).find(p => p.id === r.id)?.sourceBookIds[0] ?? null;
    if (target) onOpenBook(target, r.id);
  };

  const handleConfirmDissolve = useCallback(async (impact: DissolveImpact) => {
    setDissolveId(null);
    await dissolveProject(impact.projectId);
    await refresh();
    toast(`已解散「${impact.name}」`, {
      duration: 3000,
      action: { label: '撤销', onClick: async () => { await restoreProject(impact.projectId); await refresh(); } },
    });
  }, [refresh]);

  return (
    <div className="mb-5">
      <div className="text-[11px] font-medium text-muted-foreground mb-2 flex items-center gap-1.5">
        <Sparkles className="h-3 w-3" /> 主题研究
      </div>
      <div className="flex flex-wrap gap-2">
        {rows.map(({ topic, bookCount, firstBookId, project }) => (
          <div
            key={topic.id}
            className="group relative inline-flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2"
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${project ? 'bg-emerald-500' : 'bg-muted-foreground/40'}`} />
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold truncate max-w-[160px]">{topic.name}</div>
              <div className="text-[10.5px] text-muted-foreground">{bookCount} 本书</div>
            </div>
            {project ? (
              <>
                <button
                  onClick={() => { const t = project.sourceBookIds[0] ?? firstBookId; if (t) onOpenBook(t, project.id); }}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold rounded-md px-2 py-1 bg-emerald-600 text-white hover:bg-emerald-600/90"
                >
                  <FolderKanban className="h-3 w-3" /> 进入研究
                </button>
                <button
                  onClick={() => setDissolveId(project.id)}
                  aria-label="解散研究"
                  className="opacity-0 group-hover:opacity-100 transition-opacity rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </>
            ) : (
              <button
                onClick={() => expand(topic.id, firstBookId)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold rounded-md px-2 py-1 bg-primary text-primary-foreground hover:bg-primary/90"
              >
                <Sparkles className="h-3 w-3" /> 展开研究
              </button>
            )}
          </div>
        ))}
      </div>

      <DissolveProjectDialog
        projectId={dissolveId}
        open={dissolveId !== null}
        onOpenChange={o => { if (!o) setDissolveId(null); }}
        onConfirm={handleConfirmDissolve}
      />
    </div>
  );
}
