/**
 * useBookKnowledgeActions — 在一份资料下自建内容总结 / 概念 / 实体的那套编排
 *
 * 从资料页（BookSpacePage）搬过来给整屏阅读用：落盘 → 刷新树与索引 → 打开新页（直接可写）→ toast 撤销。
 * 「打开 / 撤销时先收拾掉这一页」这两件事各承载页形态不同（资料页是换选中行，阅读器是开 / 关标签），
 * 所以由调用方以 onOpen / onUndo 给进来，hook 只管落盘、并发门与提示。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { deleteFile } from '@/services/wiki/wikiService';
import {
  createKnowledgePage, createSummaryPage, KNOWLEDGE_LABEL, linkKnowledgeToBook, treeFileTitles, unlinkKnowledgeFromBook,
  type KnowledgeKind,
} from '@/services/topics/createKnowledge';
import { truncateTitle } from '@/components/topics/topicVisuals';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { discardWikiWrites } from './useWikiAutoSave';

/** rel → 文件名（去目录与 .md） */
const fileTitleOf = (rel: string) => (rel.split('/').pop() ?? rel).replace(/\.md$/, '');

export interface BookKnowledgeActions {
  /** 正在落盘：起名框的主按钮与「挂过来」禁用 */
  busy: boolean;
  /** 起名框开在哪一类；null = 没开 */
  newKind: KnowledgeKind | null;
  setNewKind: (kind: KnowledgeKind | null) => void;
  /** 文件树里有、索引里没有的文件名：起名框查重要算上 */
  extraTitles: string[];
  createSummary: () => Promise<void>;
  createKnowledge: (name: string) => Promise<void>;
  attachKnowledge: (rel: string) => Promise<void>;
}

export function useBookKnowledgeActions({ bookId, bookTitle, ready, flush, onOpen, onUndo }: {
  bookId: string;
  bookTitle: string;
  /** 知识库索引到位了没：没到位时一律不建（免得撞上还没读进来的同名页） */
  ready: boolean;
  /** 建之前先把正在编辑的正文存掉；存不下就不建 */
  flush: () => Promise<boolean>;
  /** 打开这一页；editing = 新建的页面直接进编辑态 */
  onOpen: (rel: string, opts?: { editing?: boolean }) => void;
  /** 撤销前先把这一页从屏幕上收掉（关标签），再删文件 */
  onUndo?: (rel: string) => void;
}): BookKnowledgeActions {
  const root = useWikiStore(s => s.root);
  const loadRoot = useWikiStore(s => s.loadRoot);
  const tree = useWikiStore(s => s.tree);
  const { index } = useWikiIndex();
  const refresh = useWikiIndexStore(s => s.refresh);
  const [newKind, setNewKind] = useState<KnowledgeKind | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  /** 内容总结在建：flush 期间 busy 还没置上，连点两下会各建一篇，用 ref 立刻挡住 */
  const summaryInFlight = useRef(false);

  useEffect(() => { void loadRoot(); }, [loadRoot]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const extraTitles = useMemo(() => treeFileTitles(tree ?? [], index.byRel), [tree, index]);

  const refreshAll = useCallback(async () => {
    await useWikiStore.getState().refreshTree?.();
    await refresh();
  }, [refresh]);

  /** 新建的撤销：先让调用方收掉这一页，再作废欠着的保存、删文件、刷新 */
  const undoCreated = useCallback((wikiRoot: string, rel: string) => {
    onUndo?.(rel);
    void (async () => {
      try {
        await discardWikiWrites(wikiRoot, rel);
        await deleteFile(wikiRoot, rel);
        await refreshAll();
      } catch {
        toast.error('撤销失败，请手动删除');
      }
    })();
  }, [onUndo, refreshAll]);

  const createSummary = useCallback(async () => {
    if (!ready || !root || busy || summaryInFlight.current) return;
    summaryInFlight.current = true;
    try {
      if (!await flush()) return;
      const takenTitles = [
        ...[...index.byRel.values()].map(page => page.title),
        ...treeFileTitles(useWikiStore.getState().tree ?? []),
      ];
      setBusy(true);
      const rel = await createSummaryPage(root, { bookId, bookTitle, takenTitles });
      await refreshAll();
      if (!mounted.current) return;
      onOpen(rel, { editing: true });
      toast(`已新建内容总结「${truncateTitle(fileTitleOf(rel), 16)}」`, {
        action: { label: '撤销', onClick: () => undoCreated(root, rel) },
      });
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : '新建内容总结失败，请重试');
    } finally {
      summaryInFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [ready, root, busy, flush, index, bookId, bookTitle, refreshAll, onOpen, undoCreated]);

  const createKnowledge = useCallback(async (name: string) => {
    const kind = newKind;
    if (!ready || !root || !kind || busy) return;
    const label = KNOWLEDGE_LABEL[kind];
    setBusy(true);
    try {
      if (!await flush()) return;
      const rel = await createKnowledgePage(root, { kind, name, bookId });
      await refreshAll();
      if (!mounted.current) return;
      setNewKind(null);
      onOpen(rel, { editing: true });
      toast(`已新建${label}「${truncateTitle(name, 12)}」，挂在这份资料下`, {
        action: { label: '撤销', onClick: () => undoCreated(root, rel) },
      });
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : `新建${label}失败，请重试`);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [newKind, ready, root, busy, flush, bookId, refreshAll, onOpen, undoCreated]);

  const attachKnowledge = useCallback(async (rel: string) => {
    const kind = newKind;
    if (!ready || !root || !kind || busy) return;
    const label = KNOWLEDGE_LABEL[kind];
    const title = index.byRel.get(rel)?.title ?? fileTitleOf(rel);
    setBusy(true);
    try {
      if (!await flush()) return;
      const wrote = await linkKnowledgeToBook(root, rel, bookId);
      await refreshAll();
      if (!mounted.current) return;
      setNewKind(null);
      onOpen(rel);
      if (wrote) {
        toast(`已把${label}「${truncateTitle(title, 12)}」挂到这份资料下`, {
          action: {
            label: '撤销',
            onClick: () => {
              void (async () => {
                try {
                  await unlinkKnowledgeFromBook(root, rel, bookId);
                  await refreshAll();
                } catch (e) {
                  toast.error(e instanceof Error && e.message ? e.message : '撤销失败，请重试');
                }
              })();
            },
          },
        });
      }
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : '挂到这份资料下失败，请重试');
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [newKind, ready, root, busy, flush, index, bookId, refreshAll, onOpen]);

  return { busy, newKind, setNewKind, extraTitles, createSummary, createKnowledge, attachKnowledge };
}
