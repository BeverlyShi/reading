/**
 * MaterialsPage — 资料 tab（问题导向知识库 · 批 1a）
 *
 * wiki 里非问题页的那部分：来源（sources/）、概念（concepts/）、实体（entities/）三段清单，
 * 点文件进 WikiPage 读/改。顶部固定一行「规范 CLAUDE.md」——写页面的规矩本身也要能在应用内改。
 */

import { useEffect } from 'react';
import { FileText, ScrollText } from 'lucide-react';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { WikiRootPrompt, filesUnder, pageTitle, useWikiTree } from '@/components/wiki/WikiTabShared';

/** 三段分组：类型色点只做识别，不做装饰（见 design-spec 1.4） */
const SECTIONS: Array<{ dir: string; label: string; dot: string; empty: string }> = [
  { dir: 'sources', label: '来源', dot: 'bg-type-epub', empty: '还没有来源页' },
  { dir: 'concepts', label: '概念', dot: 'bg-type-article', empty: '还没有概念页' },
  { dir: 'entities', label: '实体', dot: 'bg-type-video', empty: '还没有实体页' },
];

const SPEC_REL = 'CLAUDE.md';

export function MaterialsPage({ onOpenPage }: { onOpenPage: (rel: string) => void }) {
  const { root, tree } = useWikiTree();

  useEffect(() => {
    useAgentShellStore.getState().publishEnv({ kind: 'bookshelf' });
    return () => useAgentShellStore.getState().clearEnv();
  }, []);

  return (
    <div className="flex flex-col h-full bg-background">
      {/* pt-8 让开 macOS overlay 标题栏的红绿灯 */}
      <div data-tauri-drag-region className="px-6 pt-8 pb-3 shrink-0 flex items-center gap-3">
        <h1 className="text-base font-bold flex-1">资料</h1>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-10">
        {!root ? (
          <WikiRootPrompt hint="资料页是磁盘上的 markdown 文件，选一个目录当 wiki 根，这里就会列出来源 / 概念 / 实体三类页面。" />
        ) : (
          <div className="space-y-6">
            {/* 规范：agent 写页面的规矩，用户可直接在应用内改 */}
            <div
              onClick={() => onOpenPage(SPEC_REL)}
              className="group cursor-pointer flex items-center gap-2.5 rounded-xl border border-border bg-card px-4 py-3 hover:border-primary/30 hover:bg-muted/40 transition-colors"
            >
              <ScrollText className="h-4 w-4 shrink-0 text-muted-foreground/70 group-hover:text-primary" />
              <span className="text-[13px] font-semibold">规范 CLAUDE.md</span>
              <span className="text-[11px] text-muted-foreground">写页面的规矩，可直接编辑</span>
            </div>

            {SECTIONS.map(section => {
              const files = filesUnder(tree, section.dir);
              return (
                <div key={section.dir}>
                  <div className="flex items-center gap-2 mb-2">
                    <span className={`w-1.5 h-1.5 rounded-full ${section.dot}`} />
                    <span className="text-[13px] font-semibold">{section.label}</span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">{files.length}</span>
                  </div>
                  {files.length === 0 ? (
                    <div className="text-[13px] text-muted-foreground/70 px-1 py-2">{section.empty}</div>
                  ) : (
                    <div className="grid gap-1.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
                      {files.map(entry => (
                        <div
                          key={entry.relPath}
                          onClick={() => onOpenPage(entry.relPath)}
                          title={entry.relPath}
                          className="group cursor-pointer flex items-center gap-2 h-9 px-2.5 rounded-lg hover:bg-muted transition-colors"
                        >
                          <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70 group-hover:text-primary" />
                          <span className="min-w-0 truncate text-[13px] text-foreground">{pageTitle(entry)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
