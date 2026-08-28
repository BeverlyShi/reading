/**
 * WikiSection — 侧栏底部的「WIKI」分组（wiki 区域 · 批 1）
 *
 * wiki 根是用户自选的磁盘目录（真实 markdown + git），未配置时只出一个选目录按钮。
 * 树来自 wikiStore（扁平数组，层级由 relPath 表达），这里按目录逐层折出来；
 * 展开态是本地 state（不跨会话记），点文件交父级开 wiki 页。
 * 播种出来的四个分类目录行尾有「＋」新建页面：名字自动补 .md，建完刷新树并打开。
 * 文件也可能被外部 agent 直接写进磁盘，所以标题栏留了手动刷新，且窗口重新聚焦时自动重列一次。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronRight, FileText, Folder, FolderOpen, FolderPlus, Plus, RefreshCw } from 'lucide-react';
import { useWikiStore } from '@/stores/wikiStore';
import {
  createFile, sortWikiTree, validateWikiRel, WIKI_SECTION_DIRS, type WikiEntry,
} from '@/services/wiki/wikiService';
import { cn } from '@/lib/utils';

export function WikiSection({ activeRel, onOpenPage }: {
  /** 当前主舞台停在哪一页（行高亮） */
  activeRel?: string;
  onOpenPage: (rel: string) => void;
}) {
  const root = useWikiStore(s => s.root);
  const tree = useWikiStore(s => s.tree);
  const loadRoot = useWikiStore(s => s.loadRoot);
  const chooseRoot = useWikiStore(s => s.chooseRoot);
  const refreshTree = useWikiStore(s => s.refreshTree);
  const [opened, setOpened] = useState<Set<string>>(new Set());

  const lastRefreshAt = useRef(0);

  useEffect(() => { void loadRoot(); }, [loadRoot]);

  // 窗口重新聚焦 = 用户刚从外部工具切回来，顺手重列一次树（2 秒内不重复刷）
  useEffect(() => {
    const onFocus = () => {
      const now = Date.now();
      if (now - lastRefreshAt.current < 2000) return;
      lastRefreshAt.current = now;
      void refreshTree();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshTree]);

  // relPath 的父目录 → 子项。根下的项挂在 '' 上。
  const childrenOf = useMemo(() => {
    const map = new Map<string, WikiEntry[]>();
    for (const e of tree) {
      const i = e.relPath.lastIndexOf('/');
      const parent = i === -1 ? '' : e.relPath.slice(0, i);
      const list = map.get(parent);
      if (list) list.push(e); else map.set(parent, [e]);
    }
    for (const [k, v] of map) map.set(k, sortWikiTree(v));
    return map;
  }, [tree]);

  const pick = useCallback(async () => {
    try {
      await chooseRoot();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '选择目录失败，请重试');
    }
  }, [chooseRoot]);

  const refresh = useCallback(async () => {
    lastRefreshAt.current = Date.now();
    await refreshTree();
  }, [refreshTree]);

  const toggle = useCallback((rel: string) => {
    setOpened(prev => {
      const next = new Set(prev);
      if (next.has(rel)) next.delete(rel); else next.add(rel);
      return next;
    });
  }, []);

  // 新建页面：MVP 从简走 window.prompt（与「不做删除/重命名」同一档取舍）
  const createPage = useCallback(async (dirRel: string) => {
    if (!root) return;
    const raw = window.prompt(`在 ${dirRel}/ 下新建页面`, '');
    const name = raw?.trim();
    if (!name) return;
    const fileName = name.toLowerCase().endsWith('.md') ? name : `${name}.md`;
    const rel = `${dirRel}/${fileName}`;
    if (!validateWikiRel(rel)) {
      toast.error('页面名不合法');
      return;
    }
    try {
      await createFile(root, rel, `# ${fileName.replace(/\.md$/i, '')}\n`);
      await refreshTree();
      setOpened(prev => new Set(prev).add(dirRel));
      onOpenPage(rel);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '新建页面失败，请重试');
    }
  }, [root, refreshTree, onOpenPage]);

  const renderRows = (parent: string, depth: number): React.ReactNode =>
    (childrenOf.get(parent) ?? []).map(entry => {
      const open = opened.has(entry.relPath);
      const pad = 8 + depth * 12;
      if (entry.isDir) {
        return (
          <div key={entry.relPath}>
            <div
              onClick={() => toggle(entry.relPath)}
              title={entry.name}
              style={{ paddingLeft: pad }}
              className="group flex items-center gap-1.5 h-[30px] pr-2 rounded-md cursor-pointer text-[13px] text-foreground hover:bg-muted whitespace-nowrap overflow-hidden"
            >
              <span className="w-2.5 h-2.5 shrink-0 flex items-center justify-center text-muted-foreground/70">
                <ChevronRight className={cn('h-2.5 w-2.5 transition-transform', open && 'rotate-90')} />
              </span>
              <span className="w-4 h-4 shrink-0 flex items-center justify-center">
                {open
                  ? <FolderOpen className="h-4 w-4 text-muted-foreground/70" />
                  : <Folder className="h-4 w-4 text-muted-foreground/70" />}
              </span>
              <span className="truncate">{entry.name}</span>
              {WIKI_SECTION_DIRS.includes(entry.relPath) && (
                <button
                  onClick={e => { e.stopPropagation(); void createPage(entry.relPath); }}
                  title="新建页面"
                  className="ml-auto shrink-0 w-5 h-5 flex items-center justify-center rounded text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-background hover:text-foreground"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {open && renderRows(entry.relPath, depth + 1)}
          </div>
        );
      }
      const active = activeRel === entry.relPath;
      return (
        <div
          key={entry.relPath}
          onClick={() => onOpenPage(entry.relPath)}
          title={entry.name}
          style={{ paddingLeft: pad + 16 }}
          className={cn(
            'flex items-center gap-1.5 h-[30px] pr-2 rounded-md cursor-pointer text-xs whitespace-nowrap overflow-hidden',
            active ? 'text-primary bg-primary/10 font-semibold' : 'text-muted-foreground hover:bg-muted',
          )}
        >
          <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
          <span className="truncate">{entry.name}</span>
        </div>
      );
    });

  return (
    <div className="mt-2 pt-2 border-t border-dashed border-border">
      <div className="group flex items-center gap-1.5 h-[24px] px-2 text-[11px] font-semibold tracking-wide text-muted-foreground/70">
        <span className="truncate">WIKI</span>
        {root && (
          <>
            <button
              onClick={() => void refresh()}
              title="刷新文件树（外部新建的文件在这里拉进来）"
              className="ml-auto shrink-0 w-5 h-5 flex items-center justify-center rounded text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-background hover:text-foreground"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => void pick()}
              title={`重新选择 Wiki 目录（当前：${root}）`}
              className="shrink-0 w-5 h-5 flex items-center justify-center rounded text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-background hover:text-foreground"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
      {root
        ? renderRows('', 0)
        : (
          <button
            onClick={() => void pick()}
            className="w-full h-[30px] px-2 flex items-center gap-1.5 rounded-md text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <FolderPlus className="h-3.5 w-3.5 shrink-0" />
            选择 Wiki 目录
          </button>
        )}
    </div>
  );
}
