/**
 * WikiTabShared — 问题 / 资料两个 tab 共用的 wiki 零件（问题导向知识库 · 批 1a）
 *
 * 两个 tab 都直接读 wikiStore 的扁平树：挂载时 loadRoot，窗口重新聚焦时重列一次
 * （文件常被外部 agent 直接写进磁盘，逻辑从退役的 WikiSection 搬来）。
 * 未设 wiki 根时统一出「选择 wiki 目录」引导卡片。
 */

import { useCallback, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { FolderPlus } from '@/components/ui/icons';
import { useWikiStore } from '@/stores/wikiStore';
import type { WikiEntry } from '@/services/wiki/wikiService';

/**
 * wiki 根（挂载时 loadRoot、聚焦时重列树）。两个首页共用同一份 store 状态。
 * 只订阅根、不订阅树：loadRoot 末尾重列树总给一个新数组，订阅了树的页面每次挂上都会被它整页再渲染一次——
 * 侧栏切到「主题」时这第二次渲染正撞在进场动效中间（2026-12-10）。要树的地方用 hooks/data 的 useWikiTreeStructure。
 */
export function useWikiTree() {
  const root = useWikiStore(s => s.root);
  const loadRoot = useWikiStore(s => s.loadRoot);
  const refreshTree = useWikiStore(s => s.refreshTree);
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

  return { root };
}

/** 某个目录下直接挂着的 .md 文件（不递归子目录），按名称排。目录不存在就是空数组 */
export function filesUnder(tree: WikiEntry[], dir: string): WikiEntry[] {
  const prefix = `${dir}/`;
  return tree
    .filter(e => !e.isDir
      && e.relPath.startsWith(prefix)
      && !e.relPath.slice(prefix.length).includes('/')
      && e.relPath.toLowerCase().endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

/** 文件名去扩展名——列表上不必看见 .md */
export function pageTitle(entry: WikiEntry): string {
  return entry.name.replace(/\.md$/i, '');
}

/** 未设 wiki 根时的引导卡片：选定目录后 store 自动重列树，本页跟着出内容 */
export function WikiRootPrompt({ hint }: { hint: string }) {
  const { t } = useTranslation('page');
  const chooseRoot = useWikiStore(s => s.chooseRoot);
  const pick = useCallback(async () => {
    try {
      await chooseRoot();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('wikiRoot.chooseFailed'));
    }
  }, [chooseRoot, t]);

  return (
    <div className="max-w-[420px] rounded-2xl border border-dashed border-border p-6 flex flex-col items-start gap-3">
      <div className="text-ui font-semibold">{t('wikiRoot.title')}</div>
      <p className="text-xs leading-prose text-muted-foreground">{hint}</p>
      <button
        onClick={() => void pick()}
        className="inline-flex items-center gap-1.5 h-7 px-3 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition-colors"
      >
        <FolderPlus className="size-3" />
        {t('wikiRoot.choose')}
      </button>
    </div>
  );
}
