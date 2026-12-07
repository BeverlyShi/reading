/**
 * useWikiLayoutMigration — 老布局整理成「主题即文件夹」的 App 级挂载点（主题即文件夹 · 批 2，方案第八节）。
 *
 * 迁移口径见 services/wiki/migrateWikiLayout。这里管时机、征得同意与收尾：
 *   · wiki 根就绪、这个根的索引建好、书库读过、内容总结迁完（sources/ 里没有待迁的）之后才看；
 *   · 根下没有任何老目录（新根）：直接记完成标记，不打扰用户；
 *   · 有老目录且没有完成标记：弹确认框。「以后再说」本次会话不再弹，下次启动再问；「开始整理」才跑。
 *   · 跑的时候 toast 报进度；成功后刷新树、全量重建索引、重读书库；失败 toast 报错、不写完成标记，下次接着来。
 * App 里渲染一次 <WikiLayoutMigrationPrompt />。
 */

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import i18n, { currentUiLanguage } from '@/i18n';
import { discardWikiWrites, resumeWikiWrites } from '@/components/wiki/useWikiAutoSave';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { BTN, DIALOG, FOOT, GHOST, SUB, TITLE } from '@/components/topics/TopicDialogs';
import { cn } from '@/lib/utils';
import { invoke } from '@/platform';
import { placeBookFile } from '@/services/sources/sourceFiles';
import {
  hasLegacyLayout, migrateWikiLayout, type MigrationStep, type RelMove, type WikiLayoutMigrationPorts,
} from '@/services/wiki/migrateWikiLayout';
import { rekeyRelState, rewritePathRefs } from '@/services/wiki/relocate';
import { isLegacySourceRel } from '@/services/wiki/wikiIndex';
import { isWikiLayoutV2, loadWikiLayoutV2, markWikiLayoutV2Done } from '@/services/wiki/wikiLayoutFlag';
import { knowledgeFoldersRetired, markKnowledgeFoldersRetired, retireKnowledgeFolders } from '@/services/wiki/retireKnowledgeFolders';
import {
  backupDatabase, commitWiki, ensureDir, ensureGitignore, listTree, moveEntry, readFile, removeDir, writeFile,
} from '@/services/wiki/wikiService';
import { useBookStore } from '@/stores/bookStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

/** 本次会话点过「以后再说」的根 */
const dismissed = new Set<string>();
let running = false;

const journalKey = (root: string) => `wenji.wikiLayoutJournal:${root}`;

function loadJournal(root: string): RelMove[] {
  try {
    const raw = localStorage.getItem(journalKey(root));
    const value = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? value.filter(m => typeof m?.from === 'string' && typeof m?.to === 'string') : [];
  } catch {
    return [];
  }
}

function saveJournal(root: string, moves: RelMove[]): void {
  try {
    if (moves.length === 0) localStorage.removeItem(journalKey(root));
    else localStorage.setItem(journalKey(root), JSON.stringify(moves));
  } catch { /* 记不下只是重跑时少改几处状态 */ }
}

/** 产品侧 ports：磁盘走主进程命令，状态改键与路径引用复用 relocate */
export function productionMigrationPorts(root: string): WikiLayoutMigrationPorts {
  const hooks = {
    holdWrites: (rel: string) => discardWikiWrites(root, rel),
    releaseWrites: (rel: string, rewritten: boolean) => {
      resumeWikiWrites(root, rel);
      if (rewritten) useWikiStore.getState().noteExternalWrite(rel);
    },
  };
  return {
    backupDatabase: () => backupDatabase(),
    commit: message => commitWiki(root, undefined, message),
    ensureGitignore: async () => { await ensureGitignore(root); },
    listTree: () => listTree(root),
    readFile: rel => readFile(root, rel),
    writeFile: async (rel, content) => {
      await discardWikiWrites(root, rel);
      try {
        await writeFile(root, rel, content, { commit: false });
      } finally {
        resumeWikiWrites(root, rel);
      }
      useWikiStore.getState().noteExternalWrite(rel);
    },
    // 挪之前作废打开中编辑器欠着的保存：否则它会在旧路径上把文件写回来
    move: async (from, to) => {
      await discardWikiWrites(root, from);
      try {
        await moveEntry(root, from, to);
      } finally {
        resumeWikiWrites(root, from);
      }
    },
    ensureDir: (dir, keep) => ensureDir(root, dir, { keep }),
    removeEmptyDir: dir => removeDir(root, dir),
    // 书库服务带着各格式解析器（pdf.js 等），用到时才加载
    listBooks: async () => (await (await import('@/services/bookService')).getAllBooks()).map(book => ({
      id: book.id, title: book.title, format: book.format, filePath: book.filePath,
      createdAt: book.createdAt, sourceUrl: book.sourceUrl ?? null, relPath: book.relPath ?? null,
    })),
    placeBook: (book, destDir, taken) => placeBookFile(root, book, destDir, { taken }),
    movePhotos: async albumId => { await invoke('move_photo_album_into_wiki', { albumId }); },
    rekey: moves => rekeyRelState(root, moves),
    rewritePathRefs: async (index, moves) => { await rewritePathRefs(root, index, moves, { hooks }); },
    loadJournal: () => loadJournal(root),
    saveJournal: moves => saveJournal(root, moves),
    markDone: () => markWikiLayoutV2Done(root),
  };
}

/** 跑一趟迁移（用户点了「开始整理」）。返回成没成 */
export async function runWikiLayoutMigration(root: string): Promise<boolean> {
  if (running) return false;
  running = true;
  const id = toast.loading(i18n.t('app:layoutMigration.step.backup'));
  try {
    const index = useWikiIndexStore.getState().index;
    const result = await migrateWikiLayout(productionMigrationPorts(root), {
      index,
      uiLanguage: currentUiLanguage(),
      onStep: (step: MigrationStep) => toast.loading(i18n.t(`app:layoutMigration.step.${step}`), { id }),
    });
    for (const warning of result.warnings) console.warn('[wikiLayoutMigration]', warning);
    if (useWikiStore.getState().root === root) {
      await useWikiStore.getState().refreshTree();
      await useWikiIndexStore.getState().refresh();
    }
    await useBookStore.getState().loadBooks();
    toast.success(i18n.t(result.missingBooks.length > 0 ? 'app:layoutMigration.doneMissing' : 'app:layoutMigration.done'), { id });
    return true;
  } catch (e) {
    console.warn('[wikiLayoutMigration] failed:', e);
    toast.error(i18n.t('app:layoutMigration.failed', { message: e instanceof Error ? e.message : String(e) }), { id });
    // 已做的部分留在盘上：刷新一下界面，别停在挪走之前的样子
    await useWikiStore.getState().refreshTree().catch(() => {});
    await useWikiIndexStore.getState().refresh().catch(() => {});
    return false;
  } finally {
    running = false;
  }
}

/** 这一轮会话已经试过清理的根：失败了等下次启动再试，不在这里反复跑 */
const retireTried = new Set<string>();

/** 已迁好的根：一次性退役固定的「概念与实体」文件夹（见 retireKnowledgeFolders）。静默进行，失败只记日志 */
async function retireKnowledgeFoldersOnce(root: string): Promise<void> {
  if (retireTried.has(root)) return;
  retireTried.add(root);
  try {
    if (await knowledgeFoldersRetired(root)) return;
    const changed = await retireKnowledgeFolders(productionMigrationPorts(root));
    await markKnowledgeFoldersRetired(root);
    if (changed && useWikiStore.getState().root === root) {
      await useWikiStore.getState().refreshTree();
      await useWikiIndexStore.getState().refresh();
    }
  } catch (e) {
    console.warn('[retireKnowledgeFolders] failed:', e);
  }
}

/** 现在该不该问：返回要问的根，或 null（新根顺手记完成标记） */
async function rootToAsk(): Promise<string | null> {
  const { root, tree } = useWikiStore.getState();
  const { indexedRoot, loading } = useWikiIndexStore.getState();
  if (!root || indexedRoot !== root || loading || running || dismissed.has(root)) return null;
  if (isWikiLayoutV2(root) || (await loadWikiLayoutV2(root))) {
    void retireKnowledgeFoldersOnce(root);
    return null;
  }
  if (!hasLegacyLayout(tree)) {
    // 新根（或老目录早就没了）：没有可迁的，直接记成新布局
    await markWikiLayoutV2Done(root);
    return null;
  }
  // 内容总结还在往 `输出/` 迁的时候先等它（知识库服务启动时迁，迁完文件树一刷新就不剩了）
  if (tree.some(entry => !entry.isDir && isLegacySourceRel(entry.relPath))) return null;
  return root;
}

export function WikiLayoutMigrationPrompt() {
  const { t } = useTranslation('app');
  const root = useWikiStore(s => s.root);
  const tree = useWikiStore(s => s.tree);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const loading = useWikiIndexStore(s => s.loading);
  const booksLoaded = useBookStore(s => !s.loading);
  const [asking, setAsking] = useState<string | null>(null);

  useEffect(() => {
    if (!root || indexedRoot !== root || loading || !booksLoaded || asking) return;
    let cancelled = false;
    void rootToAsk().then(next => { if (!cancelled && next) setAsking(next); }).catch(() => {});
    return () => { cancelled = true; };
  }, [root, tree, indexedRoot, loading, booksLoaded, asking]);

  const later = () => {
    if (asking) dismissed.add(asking);
    setAsking(null);
  };
  const start = () => {
    const target = asking;
    // 跑完（不论成败）这一轮会话不再问：失败了下次启动再问、接着整理
    if (target) dismissed.add(target);
    setAsking(null);
    if (target) void runWikiLayoutMigration(target);
  };

  return (
    <AlertDialog open={asking !== null} onOpenChange={open => { if (!open) later(); }}>
      <AlertDialogContent className={cn(DIALOG, 'w-[440px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[440px]')}>
        <AlertDialogTitle className={TITLE}>{t('layoutMigration.title')}</AlertDialogTitle>
        <AlertDialogDescription className={SUB}>
          {t('layoutMigration.body')}
          <br />
          {t('layoutMigration.safety')}
        </AlertDialogDescription>
        <div className={FOOT}>
          <AlertDialogCancel variant="ghost" className={GHOST} onClick={later}>{t('layoutMigration.later')}</AlertDialogCancel>
          <Button className={BTN} onClick={start}>{t('layoutMigration.start')}</Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
